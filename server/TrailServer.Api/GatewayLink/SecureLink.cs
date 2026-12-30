using System.Net;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using TrailServer.Api.Configuration;
using TrailServer.Api.Web;

namespace TrailServer.Api.GatewayLink;

// The TLS port for Gateways, and the server's own certificate (docs/contracts/gateway-link-dev.md). It is made once: the
// boards trust only this one, so a new one would cut all of them off. Certificate and private key are in one file, so
// neither can be there without the other. The private key is never sent, shown or logged.
public sealed class SecureLink
{
    public const string FileName = "server-certificate.pem";
    // Why there is no secure port: switched off; the file is gone or damaged while Gateways have keys; it could not be read or written.
    public const string Off = "off", Missing = "missing", Damaged = "damaged", NotReadable = "not_readable", NotSaved = "not_saved";

    public string Url { get; private init; } = "";
    public string? Problem { get; private init; }
    public X509Certificate2? Certificate { get; private init; }
    // What an admin downloads for a board: the certificate only.
    public string CertificatePem => Certificate is null ? "" : Certificate.ExportCertificatePem() + "\n";
    public int Port => Certificate is null ? 0 : new Uri(Url).Port;

    // hasKeys: some Gateway was given this certificate, so a lost one must come back from the backup.
    public static SecureLink Open(string url, string file, bool hasKeys)
    {
        SecureLink No(string problem) => new() { Problem = problem };
        if (url.Length == 0 || file.Length == 0) return No(Off);
        try
        {
            if (File.Exists(file) && Read(file) is { } kept) return new() { Url = url, Certificate = kept };
            if (hasKeys) return No(File.Exists(file) ? Damaged : Missing);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return No(NotReadable); }
        try
        {
            var made = Make();
            PrivateFile.Replace(file, stream => stream.Write(Encoding.ASCII.GetBytes(made)));
            return Read(file) is { } read ? new() { Url = url, Certificate = read } : No(NotSaved);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return No(NotSaved); }
    }

    // Null: it is there, but it is not a certificate with its private key.
    private static X509Certificate2? Read(string file)
    {
        var text = File.ReadAllText(file);
        try
        {
            using var read = X509Certificate2.CreateFromPem(text, text);
            if (read.GetECDsaPublicKey() is null) return null;
            // Windows cannot serve with a key that is only in memory; this gives it one it can.
            return X509CertificateLoader.LoadPkcs12(read.Export(X509ContentType.Pkcs12), null);
        }
        catch (Exception error) when (error is CryptographicException or ArgumentException) { return null; }
    }

    private static string Make()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=MeshTrail Server", key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([new Oid("1.3.6.1.5.5.7.3.1")], false)); // serverAuth
        // Fixed dates: the boards do not check them, and this server's clock may be wrong when it is made.
        using var made = request.CreateSelfSigned(new(2020, 1, 1, 0, 0, 0, TimeSpan.Zero), new(2049, 12, 31, 0, 0, 0, TimeSpan.Zero));
        return made.ExportCertificatePem() + "\n" + key.ExportPkcs8PrivateKeyPem() + "\n";
    }

    // The TLS port beside the ones the server has. On it there is the Gateway link and nothing else.
    // The relay in front of it passes on a limited number of connections, so one that does not show a key in time is closed:
    // otherwise anybody on the network could take all the places and keep the Gateways out.
    // The encrypted pages (WebPages) have a port and a certificate of their own; both are opened here, as the server takes this only once.
    public void Listen(WebApplicationBuilder builder, TimeSpan untilHello, WebCertificate web)
    {
        string[] urls = [.. (string[])(Certificate is null ? [] : [Url]), .. (string[])(web.Port == 0 ? [] : [web.Url])];
        if (urls.Length == 0) return;
        var (port, webPort) = (Port, web.Port);
        builder.WebHost.ConfigureKestrel(options => options.ConfigureEndpointDefaults(listen => listen.Use(next => async connection =>
        {
            if (port == 0 || (connection.LocalEndPoint as IPEndPoint)?.Port != port) { await next(connection); return; }
            using var late = new CancellationTokenSource(untilHello);
            using var closing = late.Token.Register(connection.Abort);
            connection.Items[Waiting] = late;
            await next(connection);
        })));
        builder.WebHost.UseUrls([.. (builder.Configuration["urls"] ?? "http://localhost:5000").Split(';', StringSplitOptions.RemoveEmptyEntries), .. urls]);
        builder.WebHost.ConfigureKestrel(options => options.ConfigureHttpsDefaults(https =>
        {
            https.ServerCertificateSelector = (connection, _) => (connection?.LocalEndPoint as IPEndPoint)?.Port == webPort ? web.Certificate : Certificate;
            https.OnAuthenticate = (connection, options) =>
            {
                if ((connection.LocalEndPoint as IPEndPoint)?.Port != webPort || web.Context is not { } pages) return;
                options.ServerCertificateSelectionCallback = null; // or that one goes first, without the rest of the chain
                options.ServerCertificateContext = pages;
            };
            https.SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13; // the boards speak 1.2
        }));
    }

    private static readonly object Waiting = new();

    // Its key is right: from here on only silence closes it.
    public static void Accepted(HttpContext context)
    {
        if (context.Features.Get<IConnectionItemsFeature>()?.Items.TryGetValue(Waiting, out var late) != true) return;
        try { ((CancellationTokenSource)late!).CancelAfter(Timeout.InfiniteTimeSpan); }
        catch (ObjectDisposedException) { /* it closed meanwhile */ }
    }

    // From the connection itself, not from a header, which anybody could send to the plain port.
    public static bool IsSecure(HttpContext context) =>
        context.RequestServices.GetRequiredService<SecureLink>().Port is > 0 and var port && context.Connection.LocalPort == port;
}

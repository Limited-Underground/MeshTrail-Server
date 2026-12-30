using System.Formats.Asn1;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.Web;

// The certificates of the server's own pages. The authority is made once: an admin adds it to their phone or computer,
// and it is good only for addresses on a home network (Limits). From it comes the certificate the pages are served with,
// made anew at every start, for a new address and before it ends; nobody has to do anything for that.
// Not every device holds an authority it was given to its limits: Chrome 124 on Android does not. All of them hold the
// ones below it to theirs. So the authority signs one more, the signer, with the same limits, and its own private key is
// then gone: nobody can sign for a public site with what is on the server.
// The signer's private key is in one file only this account can read. It is never sent, shown or logged, the daily
// backup leaves it out, and the key of the pages' certificate is never written down at all.
public sealed class WebCertificate
{
    public const string FileName = "web-authority.pem";
    public const string Off = "off", Damaged = "damaged", NotReadable = "not_readable", NotSaved = "not_saved", NoAddress = "no_address";
    private const int MaximumAddresses = 8;
    private static readonly TimeSpan Before = TimeSpan.FromDays(30), After = TimeSpan.FromDays(365), Renew = TimeSpan.FromDays(60);
    private static readonly Oid ServerAuth = new("1.3.6.1.5.5.7.3.1");
    // Networks nobody can have on the internet (RFC 1918).
    private static readonly IPNetwork[] Home = [IPNetwork.Parse("10.0.0.0/8"), IPNetwork.Parse("172.16.0.0/12"), IPNetwork.Parse("192.168.0.0/16")];

    private readonly string _addressFile;
    private readonly X509Certificate2? _authority; // without a private key
    private readonly X509Certificate2? _signer;
    private readonly string? _problem;
    private volatile Served? _served;

    private sealed record Served(X509Certificate2 Certificate, SslStreamCertificateContext Context, IReadOnlyList<string> Addresses);

    public string Url { get; }

    private WebCertificate(string url, string addressFile, (X509Certificate2 Authority, X509Certificate2 Signer)? kept, string? problem) =>
        (Url, _addressFile, _authority, _signer, _problem) = (url, addressFile, kept?.Authority, kept?.Signer, problem);

    public string? Problem => _problem ?? (_served is null ? NoAddress : null);
    public int Port => _authority is null ? 0 : new Uri(Url).Port;
    public X509Certificate2? Certificate => _served?.Certificate;
    public SslStreamCertificateContext? Context => _served?.Context;
    public IReadOnlyList<string> Addresses => _served?.Addresses ?? [];
    // What a phone or computer adds: the certificate only.
    public byte[]? Authority => _authority?.RawData;

    // The start of the fingerprint a device shows for the certificate it got. Windows shows only the SHA-1 one.
    // 80 bits: nobody can make another certificate that starts with the same ones.
    public (string Windows, string Others)? CheckCodes => _authority is null ? null
        : (Grouped(_authority.GetCertHashString(HashAlgorithmName.SHA1)), Grouped(_authority.GetCertHashString(HashAlgorithmName.SHA256)));
    private static string Grouped(string hex) => string.Join(' ', hex[..20].Chunk(4).Select(part => new string(part)));

    public static WebCertificate Open(string url, string file, string addressFile)
    {
        WebCertificate No(string problem) => new(url, addressFile, null, problem);
        if (url.Length == 0 || file.Length == 0) return No(Off);
        try
        {
            // A damaged one stays as it is: with a new one, every device would have to be set up again.
            if (File.Exists(file)) return Read(file) is { } kept ? new(url, addressFile, kept, null) : No(Damaged);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return No(NotReadable); }
        try
        {
            var (authority, signer) = MakeAuthority();
            using var key = signer.GetECDsaPrivateKey()!;
            var text = authority.ExportCertificatePem() + "\n" + signer.ExportCertificatePem() + "\n" + key.ExportPkcs8PrivateKeyPem() + "\n";
            authority.Dispose();
            signer.Dispose();
            PrivateFile.Replace(file, stream => stream.Write(Encoding.ASCII.GetBytes(text)));
            return Read(file) is { } read ? new(url, addressFile, read, null) : No(NotSaved);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return No(NotSaved); }
    }

    // Also refuses one without the limits, whoever put it there.
    private static (X509Certificate2, X509Certificate2)? Read(string file)
    {
        var text = File.ReadAllText(file);
        try
        {
            var both = new X509Certificate2Collection();
            both.ImportFromPem(text);
            if (both.Count != 2 || !both.All(IsLimited)) return null;
            using var chain = new X509Chain();
            chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
            chain.ChainPolicy.CustomTrustStore.Add(both[0]);
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
            chain.ChainPolicy.DisableCertificateDownloads = true;
            chain.ChainPolicy.VerificationTime = new DateTime(2030, 1, 1, 0, 0, 0, DateTimeKind.Utc); // whatever this server's clock says
            return chain.Build(both[1]) && chain.ChainElements.Count == 2 ? (both[0], X509Certificate2.CreateFromPem(both[1].ExportCertificatePem(), text)) : null;
        }
        catch (Exception error) when (error is CryptographicException or ArgumentException) { return null; }
    }
    private static bool IsLimited(X509Certificate2 certificate) =>
        certificate.Extensions["2.5.29.30"] is { Critical: true } limits && limits.RawData.AsSpan().SequenceEqual(Limits().RawData);

    // Called at the start and every half minute. True when there is a new certificate.
    public bool Tend(DateTimeOffset now)
    {
        if (_signer is null) return false;
        var addresses = ReadAddresses();
        if (addresses is null || (addresses.Count == 0 && _served is not null)) return false; // the last ones stay in use
        if (addresses.Count == 0) return false;
        if (_served is { } old && old.Addresses.SequenceEqual(addresses) && now > old.Certificate.NotBefore && now < old.Certificate.NotAfter - Renew) return false;
        var names = new SubjectAlternativeNameBuilder();
        foreach (var address in addresses) names.AddIpAddress(IPAddress.Parse(address));
        using var made = Issue(_signer, "O=MeshTrail Server pages", names.Build(), now);
        // Windows cannot serve with a key that is only in memory; this gives it one it can.
        var certificate = X509CertificateLoader.LoadPkcs12(made.Export(X509ContentType.Pkcs12), null);
        // The signer goes along, as a device knows only the authority. Not on Windows, where I only develop: .NET would put
        // it in that account's certificate store for good.
        _served = new(certificate, SslStreamCertificateContext.Create(certificate, OperatingSystem.IsWindows() ? null : [_signer], offline: true), addresses);
        return true;
    }

    // One address on each line, written on the host (trail-server-address), as a container cannot see them.
    private List<string>? ReadAddresses()
    {
        try
        {
            if (!File.Exists(_addressFile) || new FileInfo(_addressFile).Length > 4096) return [];
            return [.. File.ReadAllLines(_addressFile).Select(line => IPAddress.TryParse(line.Trim(), out var a) ? a : null)
                .Where(a => a is not null && IsHome(a)).Select(a => a!.ToString()).Distinct().Take(MaximumAddresses)];
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    public static bool IsHome(IPAddress address) => address.AddressFamily == AddressFamily.InterNetwork && Home.Any(network => network.Contains(address));

    // The first one comes back without its private key: after this, nobody has that.
    public static (X509Certificate2 Authority, X509Certificate2 Signer) MakeAuthority()
    {
        // Fixed dates: this server's clock may be wrong when they are made.
        var (from, to) = (new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero), new DateTimeOffset(2049, 12, 31, 0, 0, 0, TimeSpan.Zero));
        using ECDsa first = ECDsa.Create(ECCurve.NamedCurves.nistP256), second = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var authority = Request("CN=MeshTrail Server", first, 1).CreateSelfSigned(from, to);
        var request = Request("O=MeshTrail Server, OU=Home network only", second, 0); // it cannot make another authority
        request.CertificateExtensions.Add(X509AuthorityKeyIdentifierExtension.CreateFromCertificate(authority, true, false));
        using var signer = request.Create(authority, from, to, Serial());
        return (X509CertificateLoader.LoadCertificate(authority.RawData), signer.CopyWithPrivateKey(second));
    }

    private static CertificateRequest Request(string subject, ECDsa key, int below)
    {
        var request = new CertificateRequest(subject, key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, true, below, true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([ServerAuth], false)); // web pages only: no programs, no mail
        request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, false));
        request.CertificateExtensions.Add(Limits());
        return request;
    }

    private static byte[] Serial()
    {
        var serial = RandomNumberGenerator.GetBytes(16);
        serial[0] = (byte)((serial[0] & 0x7f) | 0x40); // positive, and always as long
        return serial;
    }

    // Name constraints (RFC 5280, 4.2.1.10): the devices themselves refuse anything this authority signs for another
    // address or for a name. A kind of name that is not listed would be free, so names get one that cannot exist
    // (.invalid, RFC 2606), and IPv6 is shut out as a whole.
    private static X509Extension Limits()
    {
        var der = new AsnWriter(AsnEncodingRules.DER);
        void Subtree(int kind, byte[]? address, string? name = null)
        {
            using (der.PushSequence())
                if (address is not null) der.WriteOctetString(address, new Asn1Tag(TagClass.ContextSpecific, kind));
                else der.WriteCharacterString(UniversalTagNumber.IA5String, name!, new Asn1Tag(TagClass.ContextSpecific, kind));
        }
        using (der.PushSequence())
        {
            using (der.PushSequence(new Asn1Tag(TagClass.ContextSpecific, 0))) // permitted
            {
                Subtree(2, null, "meshtrail.invalid");
                foreach (var network in Home)
                    Subtree(7, [.. network.BaseAddress.GetAddressBytes(), .. BitConverter.GetBytes(IPAddress.HostToNetworkOrder((int)(uint.MaxValue << (32 - network.PrefixLength))))]);
            }
            using (der.PushSequence(new Asn1Tag(TagClass.ContextSpecific, 1))) Subtree(7, new byte[32]); // excluded: ::/0
        }
        return new X509Extension("2.5.29.30", der.Encode(), critical: true);
    }

    // subject: without a CN, which Windows itself takes for the name of a site and holds against the limits.
    // 395 days in all: Apple's devices take no more than 825, browsers in general no more than 398.
    public static X509Certificate2 Issue(X509Certificate2 authority, string subject, X509Extension? names, DateTimeOffset now)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest(subject, key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([ServerAuth], false));
        request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, false));
        request.CertificateExtensions.Add(X509AuthorityKeyIdentifierExtension.CreateFromCertificate(authority, true, false));
        if (names is not null) request.CertificateExtensions.Add(names);
        var (from, to) = (now - Before, now + After);
        if (from < authority.NotBefore) from = authority.NotBefore; // a clock that is far off
        if (to > authority.NotAfter) to = authority.NotAfter;
        using var made = request.Create(authority, from, to > from ? to : authority.NotAfter, Serial());
        return made.CopyWithPrivateKey(key);
    }
}

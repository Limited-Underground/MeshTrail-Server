using System.Formats.Asn1;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using TrailServer.Api.Configuration;

namespace TrailServer.Api.Web;

// The certificates of the server's own pages. The authority is made once: an admin adds it to their phone or computer,
// and it is good only for addresses on a home network (Limits). From it comes the certificate the pages are served with,
// made anew at every start, for a new address and before it ends; nobody has to do anything for that.
// The authority's private key is in one file only this account can read. It is never sent, shown or logged, the daily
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
    private readonly X509Certificate2? _authority;
    private readonly string? _problem;
    private volatile Served? _served;

    private sealed record Served(X509Certificate2 Certificate, IReadOnlyList<string> Addresses);

    public string Url { get; }

    private WebCertificate(string url, string addressFile, X509Certificate2? authority, string? problem) =>
        (Url, _addressFile, _authority, _problem) = (url, addressFile, authority, problem);

    public string? Problem => _problem ?? (_served is null ? NoAddress : null);
    public int Port => _authority is null ? 0 : new Uri(Url).Port;
    public X509Certificate2? Certificate => _served?.Certificate;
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
            using var made = MakeAuthority();
            var text = made.ExportCertificatePem() + "\n" + made.GetECDsaPrivateKey()!.ExportPkcs8PrivateKeyPem() + "\n";
            PrivateFile.Replace(file, stream => stream.Write(Encoding.ASCII.GetBytes(text)));
            return Read(file) is { } read ? new(url, addressFile, read, null) : No(NotSaved);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return No(NotSaved); }
    }

    // Also refuses one without the limits, whoever put it there.
    private static X509Certificate2? Read(string file)
    {
        var text = File.ReadAllText(file);
        try
        {
            var read = X509Certificate2.CreateFromPem(text, text);
            if (read.GetECDsaPrivateKey() is not null && read.Extensions["2.5.29.30"] is { Critical: true } limits && limits.RawData.AsSpan().SequenceEqual(Limits().RawData)) return read;
            read.Dispose();
            return null;
        }
        catch (Exception error) when (error is CryptographicException or ArgumentException) { return null; }
    }

    // Called at the start and every half minute. True when there is a new certificate.
    public bool Tend(DateTimeOffset now)
    {
        if (_authority is null) return false;
        var addresses = ReadAddresses();
        if (addresses is null || (addresses.Count == 0 && _served is not null)) return false; // the last ones stay in use
        if (addresses.Count == 0) return false;
        if (_served is { } old && old.Addresses.SequenceEqual(addresses) && now > old.Certificate.NotBefore && now < old.Certificate.NotAfter - Renew) return false;
        var names = new SubjectAlternativeNameBuilder();
        foreach (var address in addresses) names.AddIpAddress(IPAddress.Parse(address));
        using var made = Issue(_authority, "MeshTrail Server pages", names.Build(), now);
        // Windows cannot serve with a key that is only in memory; this gives it one it can.
        _served = new(X509CertificateLoader.LoadPkcs12(made.Export(X509ContentType.Pkcs12), null), addresses);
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

    public static X509Certificate2 MakeAuthority()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=MeshTrail Server", key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, true, 0, true)); // it cannot make another authority
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([ServerAuth], false)); // web pages only: no programs, no mail
        request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, false));
        request.CertificateExtensions.Add(Limits());
        // Fixed dates: this server's clock may be wrong when it is made.
        return request.CreateSelfSigned(new(2020, 1, 1, 0, 0, 0, TimeSpan.Zero), new(2049, 12, 31, 0, 0, 0, TimeSpan.Zero));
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

    // 395 days in all: Apple's devices take no more than 825, browsers in general no more than 398.
    public static X509Certificate2 Issue(X509Certificate2 authority, string subject, X509Extension? names, DateTimeOffset now)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=" + subject, key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([ServerAuth], false));
        request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, false));
        request.CertificateExtensions.Add(X509AuthorityKeyIdentifierExtension.CreateFromCertificate(authority, true, false));
        if (names is not null) request.CertificateExtensions.Add(names);
        var serial = RandomNumberGenerator.GetBytes(16);
        serial[0] = (byte)((serial[0] & 0x7f) | 0x40); // positive, and always as long
        var (from, to) = (now - Before, now + After);
        if (from < authority.NotBefore) from = authority.NotBefore; // a clock that is far off
        if (to > authority.NotAfter) to = authority.NotAfter;
        using var made = request.Create(authority, from, to > from ? to : authority.NotAfter, serial);
        return made.CopyWithPrivateKey(key);
    }
}

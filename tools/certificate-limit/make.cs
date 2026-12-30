#:project ../../server/TrailServer.Api/TrailServer.Api.csproj
#:property PublishAot=false
// Makes the certificates for certificate-limit.yml: what the server may sign, and what somebody with the
// private key that is on it could try. "control" is an authority without limits: a device that takes that one for a public site and not the
// server's own shows that the limits are what stops it.
// dotnet run make.cs -- <empty folder> <private address the pages are opened at>
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using TrailServer.Api.Web;

var (folder, home) = (args[0], args[1]);
var (now, site, publicAddress) = (DateTimeOffset.UtcNow, "public-site.example", "203.0.113.10");
var (limited, signer) = WebCertificate.MakeAuthority();
using var controlKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
using var control = Authority("CN=MeshTrail test control", controlKey, null);
using var underKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
using var under = Authority("CN=MeshTrail test under", underKey, signer);

File.WriteAllBytes(Path.Combine(folder, "limited.crt"), limited.RawData);
File.WriteAllBytes(Path.Combine(folder, "control.crt"), control.RawData);
File.WriteAllText(Path.Combine(folder, "limited.pem"), limited.ExportCertificatePem() + "\n");
File.WriteAllText(Path.Combine(folder, "control.pem"), control.ExportCertificatePem() + "\n");
var cases = new List<object>();
Case("control-site", site, true, control, Names([site], []));
// Shows that the public address can be reached at all.
Case("control-public-address", publicAddress, true, control, Names([], [publicAddress]));
Case("control-home", home, true, control, Names([], [home]));
Case("home", home, true, signer, Names([], [home]));
Case("site", site, false, signer, Names([site], []));
Case("site-without-names", site, false, signer, null);
Case("site-and-home", site, false, signer, Names([site], [home]));
Case("public-address", publicAddress, false, signer, Names([], [publicAddress]));
Case("under-authority", site, false, under, Names([site], []));
File.WriteAllText(Path.Combine(folder, "cases.json"), JsonSerializer.Serialize(cases));

void Case(string name, string host, bool taken, X509Certificate2 authority, X509Extension? names)
{
    using var made = WebCertificate.Issue(authority, names is null ? "CN=" + host : "O=MeshTrail test", names, now);
    var chain = made.ExportCertificatePem() + "\n" + (authority == under ? under.ExportCertificatePem() + "\n" : "") + (authority == control ? "" : signer.ExportCertificatePem() + "\n");
    cases.Add(new { name, host, port = 9440 + cases.Count, taken, cert = chain, key = made.GetECDsaPrivateKey()!.ExportPkcs8PrivateKeyPem() });
}

static X509Extension Names(string[] sites, string[] addresses)
{
    var names = new SubjectAlternativeNameBuilder();
    foreach (var name in sites) names.AddDnsName(name);
    foreach (var address in addresses) names.AddIpAddress(IPAddress.Parse(address));
    return names.Build();
}

static X509Certificate2 Authority(string subject, ECDsa key, X509Certificate2? above)
{
    var request = new CertificateRequest(subject, key, HashAlgorithmName.SHA256);
    request.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
    request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
    request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, false));
    var (from, to) = (new DateTimeOffset(2020, 1, 2, 0, 0, 0, TimeSpan.Zero), new DateTimeOffset(2049, 12, 30, 0, 0, 0, TimeSpan.Zero));
    if (above is null) return request.CreateSelfSigned(from, to);
    using var made = request.Create(above, from, to, RandomNumberGenerator.GetBytes(8));
    return made.CopyWithPrivateKey(key);
}

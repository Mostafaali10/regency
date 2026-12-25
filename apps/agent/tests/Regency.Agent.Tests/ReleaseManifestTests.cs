using Xunit;
using System.Text;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Regency.Agent.Core.Updates;

namespace Regency.Agent.Tests;

/// <summary>
/// The updater's judgement, tested without a network and without a file.
///
/// What has to be true is narrow and absolute: bytes that were not signed by the release key must
/// never be accepted, and a version that is not later must never start an install.
/// </summary>
public sealed class ReleaseManifestTests
{
    private const string Manifest =
        "{\"version\":\"0.1.1\",\"channel\":\"beta\",\"url\":\"https://example.test/agent.exe\"," +
        "\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"," +
        "\"size\":1234,\"published_at\":\"2026-12-25T00:00:00.000Z\"}";

    private static (string PublicKey, string Signature) Sign(string text)
    {
        var privateKey = new Ed25519PrivateKeyParameters(new SecureRandom());
        var publicKey = privateKey.GeneratePublicKey();

        var signer = new Ed25519Signer();
        signer.Init(true, privateKey);
        var bytes = Encoding.UTF8.GetBytes(text);
        signer.BlockUpdate(bytes, 0, bytes.Length);

        return (
            Convert.ToBase64String(publicKey.GetEncoded()),
            Convert.ToBase64String(signer.GenerateSignature()));
    }

    [Fact]
    public void Accepts_a_manifest_the_release_key_signed()
    {
        var (publicKey, signature) = Sign(Manifest);

        Assert.True(ReleaseManifestVerifier.TryVerify(Manifest, signature, publicKey, out var manifest));
        Assert.NotNull(manifest);
        Assert.Equal("0.1.1", manifest!.Version);
        Assert.Equal(1234, manifest.Size);
    }

    [Fact]
    public void Refuses_a_manifest_whose_bytes_changed_after_signing()
    {
        var (publicKey, signature) = Sign(Manifest);
        var tampered = Manifest.Replace("0.1.1", "0.1.2");

        Assert.False(ReleaseManifestVerifier.TryVerify(tampered, signature, publicKey, out _));
    }

    [Fact]
    public void Refuses_a_manifest_signed_by_another_key()
    {
        var (_, signature) = Sign(Manifest);
        var (otherPublicKey, _) = Sign(Manifest);

        Assert.False(ReleaseManifestVerifier.TryVerify(Manifest, signature, otherPublicKey, out _));
    }

    [Fact]
    public void Refuses_rubbish_instead_of_throwing()
    {
        Assert.False(ReleaseManifestVerifier.TryVerify(string.Empty, "not-base64", "not-base64", out _));
        Assert.False(ReleaseManifestVerifier.TryVerify(Manifest, "AAAA", "AAAA", out _));
    }

    [Theory]
    [InlineData("0.1.1", "0.1.0", true)]
    [InlineData("0.2.0", "0.1.9", true)]
    [InlineData("1.0.0", "0.9.9", true)]
    [InlineData("0.1.0", "0.1.0", false)]
    [InlineData("0.1.0", "0.1.1", false)]
    public void Compares_versions_field_by_field(string candidate, string current, bool newer)
    {
        Assert.Equal(newer, ReleaseManifestVerifier.IsNewer(candidate, current));
    }
}

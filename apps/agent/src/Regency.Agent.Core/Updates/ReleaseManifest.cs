using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Regency.Agent.Core.Updates;

/// <summary>What a release says about itself. Every field here is signed.</summary>
public sealed record ReleaseManifest
{
    [JsonPropertyName("version")]
    public string Version { get; init; } = string.Empty;

    [JsonPropertyName("channel")]
    public string Channel { get; init; } = string.Empty;

    [JsonPropertyName("url")]
    public string Url { get; init; } = string.Empty;

    [JsonPropertyName("sha256")]
    public string Sha256 { get; init; } = string.Empty;

    [JsonPropertyName("size")]
    public long Size { get; init; }

    [JsonPropertyName("published_at")]
    public string PublishedAt { get; init; } = string.Empty;
}

/// <summary>
/// Checking a release before running it.
///
/// The server serves a manifest and a signature over it; this is the half that decides. The public
/// key is compiled into the agent, so a server that has been taken over can refuse to hand out an
/// update but cannot hand out one it wrote itself. That is the whole reason the signature exists:
/// an updater that trusts its download server is a remote code execution feature with a version
/// number.
///
/// The signature covers the manifest's exact bytes, which is why the caller must pass the text as
/// it arrived rather than a re-serialised object.
/// </summary>
public static class ReleaseManifestVerifier
{
    /// <summary>
    /// The release signing key's public half. Rotating it means shipping a new agent, so it is
    /// one constant with one place to change.
    /// </summary>
    public const string ReleasePublicKey = "fYQQRexWOqhZfaM8UvNl2HM/49C1xeJqtpUb69TslMg=";

    /// <summary>True when the manifest arrived intact and was signed by the release key.</summary>
    public static bool TryVerify(
        string manifestJson,
        string signatureBase64,
        string publicKeyBase64,
        out ReleaseManifest? manifest)
    {
        manifest = null;

        if (string.IsNullOrWhiteSpace(manifestJson) || string.IsNullOrWhiteSpace(signatureBase64))
        {
            return false;
        }

        byte[] signature;
        byte[] publicKey;
        try
        {
            signature = Convert.FromBase64String(signatureBase64.Trim());
            publicKey = Convert.FromBase64String(publicKeyBase64.Trim());
        }
        catch (FormatException)
        {
            return false;
        }

        if (publicKey.Length != Ed25519PublicKeyParameters.KeySize)
        {
            return false;
        }

        var verifier = new Ed25519Signer();
        verifier.Init(false, new Ed25519PublicKeyParameters(publicKey, 0));
        var bytes = Encoding.UTF8.GetBytes(manifestJson);
        verifier.BlockUpdate(bytes, 0, bytes.Length);

        if (!verifier.VerifySignature(signature))
        {
            return false;
        }

        try
        {
            manifest = JsonSerializer.Deserialize<ReleaseManifest>(manifestJson);
        }
        catch (JsonException)
        {
            return false;
        }

        return manifest is not null
            && manifest.Version.Length > 0
            && manifest.Url.Length > 0
            && manifest.Sha256.Length == 64;
    }

    /// <summary>
    /// Whether <paramref name="candidate"/> is a later version than <paramref name="current"/>.
    ///
    /// Dotted numbers only, compared field by field, because that is what this product ships. A
    /// prerelease suffix is not parsed: an agent that guessed at one could decide a beta is newer
    /// than the release it replaces.
    /// </summary>
    public static bool IsNewer(string candidate, string current)
    {
        static int[] Parts(string value) =>
            value.Trim().TrimStart('v').Split('.').Select(part =>
                int.TryParse(part, out var number) ? number : 0).ToArray();

        var left = Parts(candidate);
        var right = Parts(current);
        var length = Math.Max(left.Length, right.Length);

        for (var index = 0; index < length; index += 1)
        {
            var a = index < left.Length ? left[index] : 0;
            var b = index < right.Length ? right[index] : 0;
            if (a != b)
            {
                return a > b;
            }
        }

        return false;
    }
}

using System.Text;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Regency.Agent.Core.Identity;
using Xunit;

namespace Regency.Agent.Tests;

public sealed class DeviceKeyTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "regency-key-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public void LoadOrCreateMakesOneKeyAndKeepsIt()
    {
        var store = new DeviceKeyStore(_directory);

        var first = store.LoadOrCreate(out var created);
        Assert.True(created);

        var second = store.LoadOrCreate(out var createdAgain);
        Assert.False(createdAgain);
        Assert.Equal(first.PublicKey, second.PublicKey);
    }

    [Fact]
    public void TheSeedIsNeverOnDiskInTheClear()
    {
        var store = new DeviceKeyStore(_directory);
        var key = store.LoadOrCreate(out _);

        var bytes = File.ReadAllBytes(store.FilePath);
        Assert.False(Contains(bytes, key.Seed), "the raw seed is in the sealed file");
    }

    [Fact]
    public void ASealedFileThatWillNotOpenIsReplacedRatherThanThrown()
    {
        var store = new DeviceKeyStore(_directory);
        var original = store.LoadOrCreate(out _);

        // A file copied from another machine or another Windows user: DPAPI will not open it, and
        // the agent has to recover by pairing again instead of refusing to start.
        var sealedBytes = File.ReadAllBytes(store.FilePath);
        sealedBytes[^1] ^= 0xFF;
        File.WriteAllBytes(store.FilePath, sealedBytes);

        var replaced = store.LoadOrCreate(out var created);
        Assert.True(created);
        Assert.NotEqual(original.PublicKey, replaced.PublicKey);
    }

    [Fact]
    public void ASignatureVerifiesAgainstThePublicKeyAndNotAgainstAnother()
    {
        var key = DeviceKey.Generate();
        var message = Encoding.UTF8.GetBytes("nonce-value");
        var signature = key.Sign(message);

        Assert.True(Verify(key.PublicKey, message, signature));
        Assert.False(Verify(DeviceKey.Generate().PublicKey, message, signature));
        Assert.False(Verify(key.PublicKey, Encoding.UTF8.GetBytes("nonce-valuE"), signature));
    }

    private static bool Verify(byte[] publicKey, byte[] message, byte[] signature)
    {
        var verifier = new Ed25519Signer();
        verifier.Init(false, new Ed25519PublicKeyParameters(publicKey, 0));
        verifier.BlockUpdate(message, 0, message.Length);
        return verifier.VerifySignature(signature);
    }

    private static bool Contains(byte[] haystack, byte[] needle)
    {
        if (needle.Length == 0 || haystack.Length < needle.Length)
        {
            return false;
        }
        for (var i = 0; i <= haystack.Length - needle.Length; i++)
        {
            var match = true;
            for (var j = 0; j < needle.Length; j++)
            {
                if (haystack[i + j] != needle[j])
                {
                    match = false;
                    break;
                }
            }
            if (match)
            {
                return true;
            }
        }
        return false;
    }
}

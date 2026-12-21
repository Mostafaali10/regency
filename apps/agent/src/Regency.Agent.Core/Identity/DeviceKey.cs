using System.Runtime.Versioning;
using System.Security.Cryptography;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;

namespace Regency.Agent.Core.Identity;

/// <summary>
/// The device's Ed25519 identity.
///
/// The private key never leaves the machine and is never written unsealed: <see cref="DeviceKeyStore"/>
/// hands the seed to DPAPI. What the server stores is the public key, which is what proves a
/// socket came from this machine and not from someone replaying its id.
/// </summary>
public sealed class DeviceKey
{
    private readonly Ed25519PrivateKeyParameters _privateKey;

    private DeviceKey(Ed25519PrivateKeyParameters privateKey)
    {
        _privateKey = privateKey;
        PublicKey = privateKey.GeneratePublicKey().GetEncoded();
    }

    /// <summary>The raw 32-byte public key, exactly what the server stores and expects on the wire.</summary>
    public byte[] PublicKey { get; }

    /// <summary>
    /// The 32-byte seed, for sealing only.
    ///
    /// Internal on purpose: it used to be public, which meant any code holding a DeviceKey could
    /// read the private key out of it. Only <see cref="DeviceKeyStore"/> seals it, and the tests
    /// see it through InternalsVisibleTo.
    /// </summary>
    internal byte[] Seed => _privateKey.GetEncoded();

    public static DeviceKey Generate() => new(new Ed25519PrivateKeyParameters(new SecureRandom()));

    public static DeviceKey FromSeed(byte[] seed)
    {
        ArgumentNullException.ThrowIfNull(seed);
        if (seed.Length != Ed25519PrivateKeyParameters.KeySize)
        {
            throw new ArgumentException("an Ed25519 seed is 32 bytes", nameof(seed));
        }
        return new DeviceKey(new Ed25519PrivateKeyParameters(seed, 0));
    }

    /// <summary>
    /// Sign the challenge nonce. The server verifies over the nonce string's UTF-8 bytes, so the
    /// caller must pass exactly those bytes and not a re-encoding.
    /// </summary>
    public byte[] Sign(ReadOnlySpan<byte> message)
    {
        var signer = new Ed25519Signer();
        signer.Init(true, _privateKey);
        var buffer = message.ToArray();
        signer.BlockUpdate(buffer, 0, buffer.Length);
        return signer.GenerateSignature();
    }
}

/// <summary>
/// Where the key lives on disk: one sealed file under the user's profile.
///
/// DPAPI with <see cref="DataProtectionScope.CurrentUser"/> means the file is useless on another
/// machine and useless to another user on this one. That is the property the plan's layer 1
/// test checks: copy the whole data folder to a second PC and the challenge fails, because the
/// seal will not open there.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class DeviceKeyStore
{
    private const string FileName = "device.key";

    public DeviceKeyStore(string directory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(directory);
        Directory = directory;
        FilePath = Path.Combine(directory, FileName);
    }

    public string Directory { get; }

    public string FilePath { get; }

    /// <summary>
    /// Load the key, or create one. A sealed file that will not open (copied from another machine,
    /// or a different Windows user) is not an error to crash on: it means this installation has no
    /// usable identity, so a new key is generated and the machine pairs again.
    /// </summary>
    public DeviceKey LoadOrCreate(out bool created)
    {
        if (File.Exists(FilePath))
        {
            try
            {
                var sealedSeed = File.ReadAllBytes(FilePath);
                var seed = ProtectedData.Unprotect(sealedSeed, optionalEntropy: null, DataProtectionScope.CurrentUser);
                created = false;
                return DeviceKey.FromSeed(seed);
            }
            catch (CryptographicException)
            {
                // Fall through and replace it: an unreadable key is the same as no key.
            }
        }

        var key = DeviceKey.Generate();
        System.IO.Directory.CreateDirectory(Directory);
        var protectedSeed = ProtectedData.Protect(key.Seed, optionalEntropy: null, DataProtectionScope.CurrentUser);
        File.WriteAllBytes(FilePath, protectedSeed);
        created = true;
        return key;
    }
}

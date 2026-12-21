namespace Regency.Agent.Core.Channel;

/// <summary>
/// Where the agent is allowed to talk.
///
/// The server address is configurable, and the pairing request carries a one-time code and the
/// device's public key over it. Plain HTTP to a machine that is not this one would put that on
/// the wire in the clear, so only HTTPS is accepted away from loopback. Loopback stays allowed in
/// clear because that is how the product is developed, and because nothing leaves the machine.
/// </summary>
public static class ServerEndpoint
{
    public static Uri Validate(Uri endpoint)
    {
        ArgumentNullException.ThrowIfNull(endpoint);

        if (endpoint.Scheme == Uri.UriSchemeHttps)
        {
            return endpoint;
        }

        if (endpoint.Scheme == Uri.UriSchemeHttp && endpoint.IsLoopback)
        {
            return endpoint;
        }

        throw new InvalidOperationException(
            $"The server address must use https. '{endpoint}' is not a loopback address, so the device key and pairing code would travel in the clear.");
    }
}

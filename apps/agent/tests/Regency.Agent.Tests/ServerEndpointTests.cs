using Regency.Agent.Core.Channel;
using Xunit;

namespace Regency.Agent.Tests;

public sealed class ServerEndpointTests
{
    [Theory]
    [InlineData("https://regency.example.com")]
    [InlineData("https://regency.example.com:8443/base")]
    public void HttpsIsAlwaysAllowed(string address)
    {
        var uri = new Uri(address);
        Assert.Equal(uri, ServerEndpoint.Validate(uri));
    }

    [Theory]
    [InlineData("http://127.0.0.1:3001")]
    [InlineData("http://localhost:3001")]
    public void CleartextIsAllowedOnlyOnThisMachine(string address)
    {
        var uri = new Uri(address);
        Assert.Equal(uri, ServerEndpoint.Validate(uri));
    }

    [Theory]
    [InlineData("http://regency.example.com")]
    [InlineData("http://192.168.1.10:3001")]
    public void CleartextToAnotherMachineIsRefused(string address)
    {
        var uri = new Uri(address);
        var error = Assert.Throws<InvalidOperationException>(() => ServerEndpoint.Validate(uri));
        Assert.Contains("https", error.Message, StringComparison.OrdinalIgnoreCase);
    }
}

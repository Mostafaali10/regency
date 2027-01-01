using Regency.Agent.Core.Tools;
using Xunit;

namespace Regency.Agent.Tests;

public sealed class ToolCatalogueTests
{
    [Fact]
    public void ImplementedToolsExactlyMatchTheDispatcher()
    {
        var tools = ToolCatalogue.All.Values;
        Assert.Equal(96, ToolCatalogue.All.Count);
        var implemented = tools.Where(tool => tool.Implemented).Select(tool => tool.Name).Order().ToArray();
        Assert.Equal(95, implemented.Length);
        Assert.False(ToolCatalogue.All["windows_admin"].Implemented);
        var dispatcher = new ToolDispatcher(new FsTools(new[] { Path.GetTempPath() }));
        Assert.Equal(implemented, dispatcher.HandledTools.Order());
    }
}

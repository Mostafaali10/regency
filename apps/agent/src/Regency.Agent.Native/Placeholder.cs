namespace Regency.Agent.Native;

/// <summary>
/// Post-beta. UI automation and browser control live here, and nothing else does: this project is
/// not referenced by the agent until phase PB, and no beta acceptance test counts on it.
/// </summary>
public sealed class Placeholder
{
    // TODO(regency): phase PB only - UIA element lookup, click and type, and the observe pattern
    // (frame id with TTL plus a semantic snapshot). Nothing in the beta may depend on this.
}

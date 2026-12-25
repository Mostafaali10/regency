namespace Regency.Agent.Core.Tools;

/// <summary>
/// The one place a write's mode is parsed.
///
/// The approval decision and the write itself used to read the mode differently: the policy compared
/// it case-insensitively, the write compared it exactly, so a caller that sent "CREATE" was answered
/// by the machine as a create and then executed as an overwrite. Whatever the caller labelled it, a
/// mode this class does not recognise becomes create, which is the mode that cannot replace a file
/// that is already there.
/// </summary>
public static class WriteMode
{
    public const string Create = "create";
    public const string Overwrite = "overwrite";
    public const string Append = "append";

    public static string Normalize(string? mode) =>
        (mode ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            Overwrite => Overwrite,
            Append => Append,
            _ => Create,
        };
}

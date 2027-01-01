namespace Regency.Agent.Native;

internal static class ClipboardText
{
    internal static string Read()
    {
        var text = Clipboard.GetText();
        if (System.Text.Encoding.UTF8.GetByteCount(text) > 1048576) throw new DesktopError("E_RANGE_TOO_LARGE");
        return text;
    }
}

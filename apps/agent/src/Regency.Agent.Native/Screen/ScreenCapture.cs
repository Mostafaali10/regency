using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    [DllImport("user32")] private static extern bool PrintWindow(nint hwnd, nint dc, uint flags);

    public static (int Width, int Height) Scale(int width, int height, int maxWidth, int maxHeight)
    {
        var ratio = Math.Min(1, Math.Min((double)maxWidth / width, (double)maxHeight / height));
        return (Math.Max(1, (int)Math.Round(width * ratio)), Math.Max(1, (int)Math.Round(height * ratio)));
    }

    private object Capture(JsonElement args, Window? window, bool observe, CancellationToken ct, bool guarded = false)
    {
        var bounds = window?.bounds ?? SystemInformation.VirtualScreen;
        if (bounds.Width <= 0 || bounds.Height <= 0 || (long)bounds.Width * bounds.Height > 64000000)
            throw new DesktopError("E_CAPTURE_FAILED");
        using var original = new Bitmap(bounds.Width, bounds.Height);
        using (var graphics = Graphics.FromImage(original))
        {
            if (window == null) graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            else
            {
                var dc = graphics.GetHdc();
                try { if (!PrintWindow((nint)window.hwnd, dc, 2)) throw new DesktopError("E_CAPTURE_FAILED"); }
                finally { graphics.ReleaseHdc(dc); }
            }
        }
        ct.ThrowIfCancellationRequested();
        var hash = guarded ? Fingerprint(original) : "";
        if (guarded && !observe) return hash;
        var (width, height) = Scale(bounds.Width, bounds.Height, Num(args, "maxWidth", 1920), Num(args, "maxHeight", 1080));
        using var image = new Bitmap(original, width, height);
        using var stream = new MemoryStream();
        var png = Str(args, "format") == "png";
        if (png) image.Save(stream, ImageFormat.Png);
        else
        {
            using var settings = new EncoderParameters(1);
            settings.Param[0] = new EncoderParameter(Encoder.Quality, (long)Math.Clamp(Num(args, "quality", 80), 20, 95));
            image.Save(stream, ImageCodecInfo.GetImageEncoders().Single(c => c.FormatID == ImageFormat.Jpeg.Guid), settings);
        }
        if (stream.Length > 1572864) throw new DesktopError("E_RANGE_TOO_LARGE");
        var semantic = observe && Flag(args, "semantic", true) ? Snapshot(window!, args, false, ct) : null;
        var observation_id = _frames.Remember(window?.hwnd ?? 0, Environment.TickCount64);
        if (guarded)
            _guard = new GuardFrame(observation_id, window!, width, height, GetDpiForWindow((nint)window!.hwnd),
                hash, Environment.TickCount64);
        else _preview = new Preview(observation_id, window?.hwnd ?? 0, bounds, width, height);
        return new { width, height, bounds, hwnd = window?.hwnd, semantic, observation_id,
            mimeType = png ? "image/png" : "image/jpeg", image_base64 = Convert.ToBase64String(stream.ToArray()) };
    }
}

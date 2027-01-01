using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    private sealed record Preview(Guid Id, long Hwnd, Rectangle Bounds, int Width, int Height);
    private volatile Preview? _preview;

    public static Point PixelMap(Rectangle bounds, int x, int y, int width, int height)
    {
        if (x < 0 || x >= width || y < 0 || y >= height || bounds.Width <= 0 || bounds.Height <= 0)
            throw new DesktopError("E_BAD_ARGS");
        return new Point(bounds.X + (int)((long)x * bounds.Width / width), bounds.Y + (int)((long)y * bounds.Height / height));
    }

    private Point Map(JsonElement args, Window window, bool preview, bool scroll)
    {
        var x = Num(args, "x", int.MinValue);
        var y = Num(args, "y", int.MinValue);
        if (scroll && x == int.MinValue && y == int.MinValue) return Cursor.Position;
        if (!preview && Str(args, "coords") != "image") return new Point(x, y);
        var frame = _preview ?? throw new DesktopError("E_TARGET_GONE");
        if (frame.Hwnd != 0 && (frame.Hwnd != window.hwnd || frame.Bounds != window.bounds))
            throw new DesktopError("E_TARGET_GONE");
        if (preview && (frame.Width != Num(args, "imageWidth") || frame.Height != Num(args, "imageHeight")))
            throw new DesktopError("E_BAD_ARGS");
        var point = PixelMap(frame.Bounds, x, y, frame.Width, frame.Height);
        if (!_frames.Consume(frame.Id, frame.Hwnd, Environment.TickCount64)) throw new DesktopError("E_TARGET_GONE");
        return point;
    }
}

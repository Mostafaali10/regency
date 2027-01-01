using System.Runtime.InteropServices;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public Payload Data; }
    [StructLayout(LayoutKind.Explicit)]
    private struct Payload
    {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyInput Key;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y, Data; public uint Flags, Time; public nuint Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput { public ushort Code, Scan; public uint Flags, Time; public nuint Extra; }

    [DllImport("user32", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);

    private void Send(params Input[] inputs)
    {
        if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) != inputs.Length)
            throw new DesktopError("E_FOCUS_LOST");
        _ownInput = InputTime();
    }

    private static Input Pointer(uint flags, int x = 0, int y = 0, int delta = 0) =>
        new() { Data = new Payload { Mouse = new MouseInput { X = x, Y = y, Flags = flags, Data = delta } } };

    private void Mouse(Point point, JsonElement args, bool scroll = false)
    {
        var area = SystemInformation.VirtualScreen;
        if (!area.Contains(point)) throw new DesktopError("E_BAD_ARGS");
        var x = (int)Math.Round((point.X - area.Left) * 65535d / Math.Max(1, area.Width - 1));
        var y = (int)Math.Round((point.Y - area.Top) * 65535d / Math.Max(1, area.Height - 1));
        var inputs = new List<Input> { Pointer(0xC001, x, y) }; // absolute, virtual desktop, move
        var kind = Str(args, "kind") ?? "click";
        if (scroll) inputs.Add(Pointer(0x0800, delta: Num(args, "delta", -120)));
        else if (kind != "move")
        {
            if (kind is not ("click" or "double")) throw new DesktopError("E_BAD_ARGS");
            var down = Str(args, "button") switch
            {
                "right" => 8u, "middle" => 32u, null or "left" => 2u, _ => throw new DesktopError("E_BAD_ARGS"),
            };
            var count = kind == "double" ? 2 : Math.Clamp(Num(args, "count", 1), 1, 5);
            for (var i = 0; i < count; i++) { inputs.Add(Pointer(down)); inputs.Add(Pointer(down * 2)); }
        }
        Send(inputs.ToArray());
    }
}

namespace Regency.Agent.Native;

public sealed class ObservationStore
{
    private readonly Dictionary<Guid, (long Window, long Time)> _frames = [];

    public Guid Remember(long window, long now)
    {
        lock (_frames)
        {
            foreach (var key in _frames.Where(pair => now - pair.Value.Time >= 30000).Select(pair => pair.Key).ToArray())
                _frames.Remove(key);
            if (_frames.Count >= 64) _frames.Remove(_frames.Keys.First());
            var id = Guid.NewGuid();
            _frames[id] = (window, now);
            return id;
        }
    }

    public bool Consume(Guid id, long window, long now)
    {
        lock (_frames)
            return _frames.TryGetValue(id, out var frame) && frame.Window == window &&
                now - frame.Time is >= 0 and < 30000 && _frames.Remove(id);
    }
}

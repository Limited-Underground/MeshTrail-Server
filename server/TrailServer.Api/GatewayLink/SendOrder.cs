namespace TrailServer.Api.GatewayLink;

// What goes out first while others wait here: a call for assistance, then the answers to one and "I'm OK", then the rest.
public static class SendOrder
{
    public const int Call = 0, Answer = 1, Usual = 2;

    public static int Of(string? text) => Alarms.IsCall(text) ? Call
        : Alarms.Same(text, "I'm OK") || Alarms.ServerAnswers.Any(a => Alarms.Same(text, a) || Alarms.Same(text, a.TrimEnd('?'))) ? Answer : Usual;
}

// One at a time. Who waits goes by order, and the same order by who came first.
public sealed class Turns
{
    private readonly object _gate = new();
    private readonly PriorityQueue<TaskCompletionSource, (int Order, long Came)> _waiting = new();
    private long _came;
    private bool _taken;

    public Task WaitAsync(int order)
    {
        lock (_gate)
        {
            if (!_taken) { _taken = true; return Task.CompletedTask; }
            var turn = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _waiting.Enqueue(turn, (order, _came++));
            return turn.Task;
        }
    }

    public void Release()
    {
        lock (_gate)
            if (_waiting.TryDequeue(out var next, out _)) next.SetResult(); else _taken = false;
    }
}

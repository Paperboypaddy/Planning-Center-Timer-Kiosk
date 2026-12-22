part of '../main.dart';

class _Console extends StatelessWidget {
  const _Console(this.c, {required this.wide});
  final app.TimerController c;
  final bool wide;
  @override
  Widget build(BuildContext context) {
    final t = c.timer;
    if (t == null) return const Center(child: CircularProgressIndicator());
    if (t.items.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const _Spotlight(),
          const SizedBox(height: 24),
          const _Heading(
            'Ready for service',
            detail: 'Load a saved service or import an upcoming plan from Planning Center.',
          ),
          const SizedBox(height: 24),
          FilledButton.icon(
            onPressed: c.busy ? null : () => _services(context, c),
            icon: const Icon(Icons.event_note_rounded),
            label: const Text('Choose service'),
          ),
        ],
      );
    }
    final schedule = t.times
        .where((time) => t.data['schedule'] == time['id'])
        .firstOrNull;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Option(
          title: t.name.isEmpty ? 'Choose service' : t.name,
          icon: Icons.event_note_rounded,
          trailing: Icons.expand_more_rounded,
          tip: 'Services',
          onTap: c.busy ? null : () => _services(context, c),
        ),
        const SizedBox(height: 16),
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xff252944), Color(0xff171b2b)],
            ),
            border: Border.all(color: _line),
            borderRadius: BorderRadius.circular(26),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _Clock(t),
                if (t.nextTitle case final next?) ...[
                  const SizedBox(height: 16),
                  Text.rich(
                    TextSpan(
                      children: [
                        TextSpan(
                          text: 'Up next   ',
                          style: _type(15, color: _muted),
                        ),
                        TextSpan(
                          text: next,
                          style: _type(15, weight: FontWeight.w600),
                        ),
                      ],
                    ),
                    textAlign: TextAlign.center,
                  ),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        _Transport(c, t),
        if (t.times.isNotEmpty) ...[
          const SizedBox(height: 16),
          _Option(
            title: schedule == null
                ? 'Follow scheduled time'
                : 'Following schedule',
            detail: schedule == null
                ? null
                : _date(context, schedule['startsAt']),
            icon: Icons.schedule_rounded,
            highlight: schedule != null,
            onTap: c.busy ? null : () => _schedule(context, c, t),
          ),
          if (schedule != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text(
                'Using timer controls or selecting an item returns to manual timing.',
                style: _type(14, color: _muted),
              ),
            ),
        ],
        if (!wide) ...[const SizedBox(height: 26), _Order(c, t)],
      ],
    );
  }
}

class _Clock extends StatefulWidget {
  const _Clock(this.timer);
  final TimerSnapshot timer;
  @override
  State<_Clock> createState() => _ClockState();
}

class _ClockState extends State<_Clock> {
  Timer? ticker;
  @override
  void initState() {
    super.initState();
    _sync();
  }

  @override
  void didUpdateWidget(_Clock oldWidget) {
    super.didUpdateWidget(oldWidget);
    _sync();
  }

  void _sync() {
    ticker?.cancel();
    if (!widget.timer.running) return;
    // Repaint at a digit boundary instead of continuously rebuilding the controls.
    final ms = widget.timer.remaining();
    ticker = Timer(Duration(milliseconds: (ms - 1) % 1000 + 1), () {
      if (!mounted) return;
      setState(() {});
      _sync();
    });
  }

  @override
  void dispose() {
    ticker?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.timer;
    final ms = t.remaining();
    final overtime = ms < 0;
    final warning = ms <= t.warning * 1000;
    final tone = overtime
        ? _rose
        : warning
        ? _amber
        : t.running
        ? _mint
        : _accent;
    final label = overtime
        ? 'Overtime'
        : warning
        ? 'Time low'
        : t.running
        ? 'Remaining'
        : 'Paused';
    final mode = t.scheduled
        ? 'Scheduled'
        : t.running
        ? 'Running'
        : 'Paused';
    final active = t.index >= 0 && t.index < t.items.length;
    final total = active
        ? ((t.items[t.index]['seconds'] as num?) ?? 0) * 1000
        : 0;
    final value = formatDuration((ms / 1000).ceil());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 10,
          runSpacing: 6,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  t.scheduled
                      ? Icons.schedule_rounded
                      : t.running
                      ? Icons.play_arrow_rounded
                      : Icons.pause_rounded,
                  size: 18,
                  color: tone,
                ),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    warning ? '$mode · $label' : mode,
                    style: _type(14, color: tone, weight: FontWeight.w700),
                  ),
                ),
              ],
            ),
            if (active)
              Text(
                'Item ${t.index + 1} of ${t.items.length}',
                style: _type(14, color: _muted, weight: FontWeight.w500),
              ),
          ],
        ),
        const SizedBox(height: 15),
        Semantics(
          header: true,
          child: Text(
            t.title,
            textAlign: TextAlign.center,
            style: _type(25, weight: FontWeight.w600, spacing: -.65),
          ),
        ),
        const SizedBox(height: 4),
        Semantics(
          label: '${overtime ? 'Overtime' : 'Remaining'} $value',
          excludeSemantics: true,
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              value,
              style: _type(
                124,
                color: warning ? tone : _paper,
                weight: FontWeight.w700,
                spacing: -5,
                height: 1.1,
              ).copyWith(fontFeatures: _digits),
            ),
          ),
        ),
        if (total > 0) ...[
          const SizedBox(height: 16),
          CustomPaint(
            size: const Size.fromHeight(12),
            painter: _Ticks((ms / total).clamp(0, 1), tone),
          ),
        ],
      ],
    );
  }
}

class _Ticks extends CustomPainter {
  const _Ticks(this.value, this.color);
  final double value;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    const count = 45;
    final gap = size.width / count;
    final paint = Paint()
      ..strokeWidth = gap * .55
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < count; i++) {
      final x = gap * (i + .5);
      paint.color = i < value * count ? color : const Color(0xff484E67);
      final inset = i % 5 == 2 ? 1.5 : 3.5;
      canvas.drawLine(Offset(x, inset), Offset(x, size.height - inset), paint);
    }
  }

  @override
  bool shouldRepaint(_Ticks oldDelegate) =>
      value != oldDelegate.value || color != oldDelegate.color;
}

class _Transport extends StatelessWidget {
  const _Transport(this.c, this.t);
  final app.TimerController c;
  final TimerSnapshot t;
  @override
  Widget build(BuildContext context) {
    Widget skip(bool forward) {
      final index = t.index + (forward ? 1 : -1);
      return FilledButton(
        style: FilledButton.styleFrom(
          backgroundColor: _panel,
          foregroundColor: _paper,
          minimumSize: const Size(48, 68),
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
        ),
        onPressed: c.busy || index < 0 || index >= t.items.length
            ? null
            : () => c.command('jump', {'index': index}),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              forward ? Icons.skip_next_rounded : Icons.skip_previous_rounded,
              size: 26,
            ),
            Text(
              forward ? 'Next' : 'Back',
              style: const TextStyle(fontSize: 14),
            ),
          ],
        ),
      );
    }

    final play = FilledButton.icon(
      style: FilledButton.styleFrom(
        minimumSize: const Size(48, 68),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
      ),
      onPressed: c.busy ? null : () => c.command(t.running ? 'pause' : 'start'),
      icon: Icon(
        t.running ? Icons.pause_rounded : Icons.play_arrow_rounded,
        size: 30,
      ),
      label: Text(
        t.running ? 'Pause' : 'Start',
        style: const TextStyle(fontSize: 19),
      ),
    );
    Widget adjust(String label, int seconds) => TextButton(
      style: TextButton.styleFrom(
        foregroundColor: _paper,
        padding: const EdgeInsets.symmetric(horizontal: 4),
      ),
      onPressed: c.busy || seconds == 0 && t.index < 0
          ? null
          : () => seconds == 0
                ? c.command('reset')
                : c.command('adjust', {'seconds': seconds}),
      child: Text(
        label,
        semanticsLabel: seconds == 0
            ? 'Reset and pause current item'
            : seconds < 0
            ? 'Subtract one minute'
            : 'Add one minute',
        textAlign: TextAlign.center,
      ),
    );
    return LayoutBuilder(
      builder: (context, box) {
        final scale = MediaQuery.textScalerOf(context).scale(16) / 16;
        final compact = box.maxWidth < 285 * scale;
        final tiny = box.maxWidth < 205 * scale;
        final before = skip(false), after = skip(true);
        final subtract = adjust('−1 min', -60),
            add = adjust('+1 min', 60),
            reset = adjust('Reset', 0);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 10,
          children: [
            if (compact) ...[
              play,
              Row(
                spacing: 10,
                children: [
                  Expanded(child: before),
                  Expanded(child: after),
                ],
              ),
            ] else
              Row(
                spacing: 10,
                children: [
                  Expanded(child: before),
                  Expanded(flex: 2, child: play),
                  Expanded(child: after),
                ],
              ),
            DecoratedBox(
              decoration: BoxDecoration(
                border: Border.all(color: _line),
                borderRadius: BorderRadius.circular(16),
              ),
              child: tiny
                  ? Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [subtract, reset, add],
                    )
                  : Row(
                      children: [
                        Expanded(child: subtract),
                        const SizedBox(
                          width: 1,
                          height: 20,
                          child: ColoredBox(color: _line),
                        ),
                        Expanded(child: reset),
                        const SizedBox(
                          width: 1,
                          height: 20,
                          child: ColoredBox(color: _line),
                        ),
                        Expanded(child: add),
                      ],
                    ),
            ),
          ],
        );
      },
    );
  }
}

class _Order extends StatelessWidget {
  const _Order(this.c, this.t);
  final app.TimerController c;
  final TimerSnapshot t;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Semantics(
        header: true,
        child: Text(
          'Service order',
          style: _type(22, weight: FontWeight.w700, spacing: -.55),
        ),
      ),
      const SizedBox(height: 12),
      for (var i = 0; i < t.items.length; i++) _item(context, i),
    ],
  );
  Widget _item(BuildContext context, int i) {
    final item = t.items[i];
    final active = i == t.index;
    final seconds = (item['seconds'] as num?)?.toInt() ?? 0;
    final time = i < t.starts.length ? t.starts[i] : null;
    final meta = [
      if (item['pre'] == true) 'Pre-service',
      if (time is num)
        TimeOfDay.fromDateTime(
          DateTime.fromMillisecondsSinceEpoch(time.toInt()),
        ).format(context),
    ].join(' · ');
    final duration = Text(
      seconds == 0 ? 'Untimed' : formatDuration(seconds),
      style: _type(
        15,
        color: active ? _accent : _muted,
      ).copyWith(fontFeatures: _digits),
    );
    final narrow =
        MediaQuery.textScalerOf(context).scale(16) > 20 ||
        MediaQuery.sizeOf(context).width < 360;
    return Semantics(
      selected: active,
      child: Material(
        color: active ? _layer : Colors.transparent,
        borderRadius: BorderRadius.circular(16),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: c.busy ? null : () => c.command('jump', {'index': i}),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 16),
            child: Row(
              children: [
                SizedBox(
                  width: 30,
                  child: active
                      ? Icon(
                          t.running
                              ? Icons.play_arrow_rounded
                              : Icons.pause_rounded,
                          color: _accent,
                          semanticLabel: 'Current item ${i + 1}',
                        )
                      : Text(
                          '${i + 1}'.padLeft(2, '0'),
                          textAlign: TextAlign.center,
                          style: _type(
                            14,
                            color: _muted,
                          ).copyWith(fontFeatures: _digits),
                        ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item['title']?.toString() ?? 'Untitled item',
                        style: _type(
                          17,
                          color: active ? _accent : _paper,
                          weight: active ? FontWeight.w700 : FontWeight.w500,
                        ),
                      ),
                      if (meta.isNotEmpty)
                        Text(meta, style: _type(14, color: _muted)),
                      if (narrow) duration,
                    ],
                  ),
                ),
                if (!narrow) ...[const SizedBox(width: 12), duration],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

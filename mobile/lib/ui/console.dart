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
          _Heading(
            context.tr('Ready for service'),
            detail: context.tr(
              c.demoKiosk || c.demoMode
                  ? 'Load a saved service or import a sample plan.'
                  : 'Load a saved service or import an upcoming plan from Planning Center.',
            ),
          ),
          const SizedBox(height: 24),
          if (t.control?.enabled == true) _ControlStatus(c, t.control!),
          if (context.readOnly || c.reconnecting)
            _Restriction(c)
          else if (c.supportsPcoSignIn && !c.pcoConnected && c.canAdminister)
            FilledButton.icon(
              onPressed: c.busy
                  ? null
                  : () => _planningCenterSignIn(context, c),
              icon: const Icon(Icons.login_rounded),
              label: Text(context.tr('Sign in to Planning Center')),
            )
          else if (!t.needsControl)
            FilledButton.icon(
              onPressed: c.busy ? null : () => _services(context, c),
              icon: const Icon(Icons.event_note_rounded),
              label: Text(context.tr('Choose service')),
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
        if (!context.restricted && !c.reconnecting)
          _Option(
            title: t.name.isEmpty ? context.tr('Choose service') : t.name,
            icon: Icons.event_note_rounded,
            trailing: Icons.expand_more_rounded,
            tip: context.tr('Services'),
            onTap: c.busy ? null : () => _services(context, c),
          ),
        if (!context.restricted &&
            !c.reconnecting &&
            c.supportsPcoSignIn &&
            !c.pcoConnected)
          _Option(
            title: context.tr('Sign in to Planning Center'),
            icon: Icons.login_rounded,
            onTap: c.busy ? null : () => _planningCenterSignIn(context, c),
          ),
        const SizedBox(height: 16),
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [context.layer, context.panel],
            ),
            border: Border.all(color: context.line),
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
                          text: context.tr('Up next   '),
                          style: _type(15, color: context.muted),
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
        if (t.control?.enabled == true) _ControlStatus(c, t.control!),
        if (context.readOnly || c.reconnecting)
          _Restriction(c)
        else if (!t.needsControl)
          _Transport(c, t, essential: true),
        if (t.control?.enabled == true && c.canOperate) _EmergencyHold(c, t),
        if (c.supportsCues) _CueControls(c),
        for (final panel in context.prefs.controlPanels)
          if (!context.prefs.hiddenPanels.contains(panel)) ...[
            if (panel == ControlPanel.adjustments &&
                !context.restricted &&
                !c.reconnecting) ...[
              const SizedBox(height: 10),
              _Transport(c, t, adjustmentsOnly: true),
            ],
            if (panel == ControlPanel.scheduling &&
                !context.restricted &&
                !c.reconnecting &&
                t.times.isNotEmpty) ...[
              const SizedBox(height: 16),
              _Option(
                title: schedule == null
                    ? context.tr('Follow scheduled time')
                    : context.tr('Following schedule'),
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
                    context.tr(
                      'Using timer controls or selecting an item returns to manual timing.',
                    ),
                    style: _type(14, color: context.muted),
                  ),
                ),
            ],
            if (panel == ControlPanel.production && c.supportsProduction) ...[
              const SizedBox(height: 16),
              _ProductionControls(c, t),
            ],
            if (panel == ControlPanel.order && !wide) ...[
              const SizedBox(height: 26),
              _Order(c, t),
            ],
          ],
      ],
    );
  }
}

class _Clock extends StatefulWidget {
  const _Clock(this.timer, {this.stage = false});
  final bool stage;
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
    final tone = t.held
        ? context.rose
        : overtime
        ? context.rose
        : warning
        ? context.amber
        : t.running
        ? context.mint
        : context.accent;
    final label = overtime
        ? context.tr('Overtime')
        : warning
        ? context.tr('Time low')
        : t.running
        ? context.tr('Remaining')
        : context.tr('Paused');
    final mode = t.held
        ? context.tr('Emergency hold')
        : t.scheduled
        ? context.tr('Scheduled')
        : t.running
        ? context.tr('Running')
        : context.tr('Paused');
    final active = t.index >= 0 && t.index < t.items.length;
    final total = active
        ? ((t.items[t.index]['seconds'] as num?) ?? 0) * 1000
        : 0;
    final value = formatDuration((ms / 1000).ceil());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (t.supportsTimingModes)
          Text(
            context.tr(t.timingModeLabel),
            style: _type(13, color: context.muted),
          ),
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
                  t.held
                      ? Icons.pause_circle_outline
                      : overtime
                      ? Icons.timer_off_outlined
                      : warning
                      ? Icons.warning_amber_rounded
                      : t.scheduled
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
                    warning && !t.held ? '$mode · $label' : mode,
                    style: _type(14, color: tone, weight: FontWeight.w700),
                  ),
                ),
              ],
            ),
            if (active)
              Text(
                context.phrase('Item {index} of {count}', {
                  'index': t.index + 1,
                  'count': t.items.length,
                }),
                style: _type(14, color: context.muted, weight: FontWeight.w500),
              ),
          ],
        ),
        const SizedBox(height: 15),
        Semantics(
          header: true,
          child: Text(
            t.hasTitleLabel ? context.tr(t.title) : t.title,
            textAlign: TextAlign.center,
            style: _type(25, weight: FontWeight.w600, spacing: -.65),
          ),
        ),
        const SizedBox(height: 4),
        Semantics(
          label:
              '${overtime ? context.tr('Overtime') : context.tr('Remaining')} $value',
          excludeSemantics: true,
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              value,
              style: _type(
                widget.stage ? 200 : 124,
                color: warning ? tone : context.paper,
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
            painter: _Ticks((ms / total).clamp(0, 1), tone, context.line),
          ),
        ],
      ],
    );
  }
}

class _Ticks extends CustomPainter {
  const _Ticks(this.value, this.color, this.track);
  final Color track;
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
      paint.color = i < value * count ? color : track;
      final inset = i % 5 == 2 ? 1.5 : 3.5;
      canvas.drawLine(Offset(x, inset), Offset(x, size.height - inset), paint);
    }
  }

  @override
  bool shouldRepaint(_Ticks oldDelegate) =>
      value != oldDelegate.value ||
      color != oldDelegate.color ||
      track != oldDelegate.track;
}

class _Transport extends StatelessWidget {
  const _Transport(
    this.c,
    this.t, {
    this.essential = false,
    this.adjustmentsOnly = false,
  });
  final bool essential, adjustmentsOnly;
  final app.TimerController c;
  final TimerSnapshot t;
  @override
  Widget build(BuildContext context) {
    Widget skip(bool forward) {
      final index = t.index + (forward ? 1 : -1);
      return FilledButton(
        style: FilledButton.styleFrom(
          backgroundColor: context.panel,
          foregroundColor: context.paper,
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
              forward ? context.tr('Next') : context.tr('Back'),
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
        t.running ? context.tr('Pause') : context.tr('Start'),
        style: const TextStyle(fontSize: 19),
      ),
    );
    Widget adjust(String label, int seconds) => TextButton(
      style: TextButton.styleFrom(
        foregroundColor: context.paper,
        padding: const EdgeInsets.symmetric(horizontal: 4),
      ),
      onPressed:
          c.busy ||
              (t.anchoredTiming && seconds != 0) ||
              seconds == 0 && t.index < 0
          ? null
          : () => seconds == 0 ? c.command('reset') : c.adjustTime(seconds),
      child: Text(
        label,
        semanticsLabel: seconds == 0
            ? context.tr('Reset and pause current item')
            : seconds < 0
            ? '${context.tr('Subtract')} ${_stepLabel(context, seconds.abs())}'
            : '${context.tr('Add')} ${_stepLabel(context, seconds)}',
        textAlign: TextAlign.center,
      ),
    );
    return LayoutBuilder(
      builder: (context, box) {
        final scale = MediaQuery.textScalerOf(context).scale(16) / 16;
        final compact = box.maxWidth < 285 * scale;
        final tiny = box.maxWidth < 205 * scale;
        final before = skip(false), after = skip(true);
        final step = _step(c);
        final amount = _stepLabel(context, step);
        final subtract = adjust('−$amount', -step),
            add = adjust('+$amount', step),
            reset = adjust(context.tr('Reset'), 0);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 10,
          children: [
            if (!adjustmentsOnly && compact) ...[
              play,
              Row(
                spacing: 10,
                children: [
                  Expanded(child: before),
                  Expanded(child: after),
                ],
              ),
            ] else if (!adjustmentsOnly)
              Row(
                spacing: 10,
                children: [
                  Expanded(child: before),
                  Expanded(flex: 2, child: play),
                  Expanded(child: after),
                ],
              ),
            if (!essential)
              DecoratedBox(
                decoration: BoxDecoration(
                  border: Border.all(color: context.line),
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
                          SizedBox(
                            width: 1,
                            height: 20,
                            child: ColoredBox(color: context.line),
                          ),
                          Expanded(child: reset),
                          SizedBox(
                            width: 1,
                            height: 20,
                            child: ColoredBox(color: context.line),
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
          context.tr('Service order'),
          style: _type(22, weight: FontWeight.w700, spacing: -.55),
        ),
      ),
      const SizedBox(height: 12),
      _Timeline(t),
      const SizedBox(height: 16),
      for (var i = 0; i < t.items.length; i++) _item(context, i),
    ],
  );
  Widget _item(BuildContext context, int i) {
    final item = t.items[i];
    final active = i == t.index;
    final seconds = (item['seconds'] as num?)?.toInt() ?? 0;
    final time = i < t.starts.length ? t.starts[i] : null;
    final meta = [
      if (item['pre'] == true) context.tr('Pre-service'),
      if (time is num)
        TimeOfDay.fromDateTime(
          DateTime.fromMillisecondsSinceEpoch(time.toInt()),
        ).format(context),
    ].join(' · ');
    final duration = Text(
      seconds == 0 ? context.tr('Untimed') : formatDuration(seconds),
      style: _type(
        15,
        color: active ? context.accent : context.muted,
      ).copyWith(fontFeatures: _digits),
    );
    final narrow =
        MediaQuery.textScalerOf(context).scale(16) > 20 ||
        MediaQuery.sizeOf(context).width < 360;
    return Semantics(
      selected: active,
      child: Material(
        color: active ? context.layer : Colors.transparent,
        borderRadius: BorderRadius.circular(16),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: c.busy || context.restricted || c.reconnecting
              ? null
              : () => c.command('jump', {'index': i}),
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
                          color: context.accent,
                          semanticLabel: context.phrase(
                            'Current item {index}',
                            {'index': i + 1},
                          ),
                        )
                      : Text(
                          '${i + 1}'.padLeft(2, '0'),
                          textAlign: TextAlign.center,
                          style: _type(
                            14,
                            color: context.muted,
                          ).copyWith(fontFeatures: _digits),
                        ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item['title']?.toString() ??
                            context.tr('Untitled item'),
                        style: _type(
                          17,
                          color: active ? context.accent : context.paper,
                          weight: active ? FontWeight.w700 : FontWeight.w500,
                        ),
                      ),
                      if (meta.isNotEmpty)
                        Text(meta, style: _type(14, color: context.muted)),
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

class _ControlStatus extends StatelessWidget {
  const _ControlStatus(this.c, this.control);
  final app.TimerController c;
  final TimerControl control;

  @override
  Widget build(BuildContext context) {
    final available = control.holder == null;
    final status = control.mine
        ? context.tr('You have control')
        : available
        ? context.tr('Control available')
        : '${context.tr('In control')} · ${control.holder}';
    return Wrap(
      alignment: WrapAlignment.spaceBetween,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 8,
      children: [
        Text(status, style: _type(15, weight: FontWeight.w600)),
        if (c.canOperate &&
            !context.prefs.observerMode &&
            (available || control.mine || c.canAdminister))
          TextButton(
            onPressed: !c.canUseOperatorControls
                ? null
                : () async {
                    if (available ||
                        control.mine ||
                        await _confirm(
                          context,
                          'Release another controller?',
                          status,
                          action: 'Release control',
                        )) {
                      await c.changeControl(
                        control,
                        available ? 'take' : 'release',
                      );
                    }
                  },
            child: Text(
              context.tr(available ? 'Take control' : 'Release control'),
            ),
          ),
      ],
    );
  }
}

class _Restriction extends StatelessWidget {
  const _Restriction(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) {
    final observer = context.prefs.observerMode || !c.canOperate;
    final held = c.timer?.held == true;
    final retry = c.reconnecting;
    return _Option(
      title: context.tr(
        retry
            ? 'Reconnecting…'
            : held
            ? 'Emergency hold'
            : observer
            ? 'Observer mode'
            : 'Controls locked',
      ),
      icon: retry
          ? Icons.sync_rounded
          : observer
          ? Icons.visibility_outlined
          : Icons.lock_outline_rounded,
      detail: context.tr(
        retry
            ? 'Showing the last sync. Tap to retry.'
            : held
            ? 'Release the hold to resume controls'
            : observer
            ? 'Read-only on this device'
            : 'Tap to unlock',
      ),
      onTap: retry
          ? c.retryConnection
          : held || !c.canOperate
          ? null
          : observer
          ? () => _preferences(context, c)
          : () => _toggleLock(context),
    );
  }
}

/// Keeps the clock and transport in view together on landscape phones. Focus
/// mode removes navigation through the plan and all secondary timer actions.
class _Stage extends StatelessWidget {
  const _Stage(this.c, {required this.landscape, required this.focused});
  final app.TimerController c;
  final bool landscape, focused;

  @override
  Widget build(BuildContext context) {
    final t = c.timer!;
    final clock = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        _Clock(t, stage: true),
        if (t.nextTitle case final title?) ...[
          const SizedBox(height: 14),
          Text(
            '${context.tr('Up next   ')}$title',
            style: _type(16, color: context.muted),
            textAlign: TextAlign.center,
          ),
        ],
      ],
    );
    final buttons = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (c.message != null) _Notice(c),
        if (t.control?.enabled == true) _ControlStatus(c, t.control!),
        if (c.reconnecting || context.readOnly)
          _Restriction(c)
        else if (!t.needsControl)
          _Transport(
            c,
            t,
            essential:
                focused ||
                context.prefs.hiddenPanels.contains(ControlPanel.adjustments),
          ),
        if (c.supportsCues) _CueControls(c),
        if (c.supportsProduction) ...[
          if (t.stageCue case final cue?)
            Text(cue, style: _type(16, color: context.accent)),
          if (c.canOperate) _EmergencyHold(c, t),
          if (!focused)
            TextButton(
              onPressed: () => _sheet<void>(
                context,
                'Production controls',
                _ProductionControls(c, t),
              ),
              child: Text(context.tr('Production tools')),
            ),
        ],
      ],
    );
    Widget pane(Widget child) => Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
        child: child,
      ),
    );
    if (!landscape) {
      return pane(
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            clock,
            const SizedBox(height: 32),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 540),
              child: buttons,
            ),
          ],
        ),
      );
    }
    return Row(
      children: [
        Expanded(flex: 11, child: pane(clock)),
        Expanded(
          flex: 10,
          child: pane(
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                buttons,
                if (!focused) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    alignment: WrapAlignment.center,
                    children: [
                      if (!context.prefs.hiddenPanels.contains(
                        ControlPanel.order,
                      ))
                        TextButton.icon(
                          onPressed: () => _sheet<void>(
                            context,
                            'Timeline',
                            ListenableBuilder(
                              listenable: c,
                              builder: (context, _) => c.timer == null
                                  ? const SizedBox()
                                  : _Order(c, c.timer!),
                            ),
                          ),
                          icon: const Icon(Icons.format_list_bulleted_rounded),
                          label: Text(context.tr('Service order')),
                        ),
                      if (!context.restricted && !c.reconnecting)
                        IconButton(
                          tooltip: context.tr('Services'),
                          onPressed: c.busy
                              ? null
                              : () => _services(context, c),
                          icon: const Icon(Icons.event_note_rounded),
                        ),
                      if (!context.restricted &&
                          !c.reconnecting &&
                          t.times.isNotEmpty &&
                          !context.prefs.hiddenPanels.contains(
                            ControlPanel.scheduling,
                          ))
                        IconButton(
                          tooltip: context.tr('Follow scheduled time'),
                          onPressed: c.busy
                              ? null
                              : () => _schedule(context, c, t),
                          icon: const Icon(Icons.schedule_rounded),
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _Timeline extends StatelessWidget {
  const _Timeline(this.timer);
  final TimerSnapshot timer;
  @override
  Widget build(BuildContext context) {
    final durations = [
      for (final row in timer.items) (row['seconds'] as num?)?.toInt() ?? 0,
    ];
    final total = durations.fold<int>(0, (sum, n) => sum + n);
    final i = timer.index;
    final rest = durations.skip(i + 1).fold<int>(0, (sum, n) => sum + n);
    final remaining = math.max(0, (timer.remaining() / 1000).ceil());
    final projected = DateTime.now().add(Duration(seconds: rest + remaining));
    final finish =
        timer.scheduled &&
            timer.starts.length == durations.length &&
            timer.starts.last is num
        ? DateTime.fromMillisecondsSinceEpoch(
            (timer.starts.last as num).toInt() + durations.last * 1000,
          )
        : projected;
    final time = TimeOfDay.fromDateTime(finish).format(context);
    final displayTime = DateUtils.isSameDay(DateTime.now(), finish)
        ? time
        : '${MaterialLocalizations.of(context).formatMediumDate(finish)} · $time';
    final caption = context.tr(
      timer.scheduled
          ? 'Scheduled end'
          : timer.running
          ? 'Est. finish'
          : 'If started now',
    );
    final active = i >= 0 && i < durations.length;
    final completed = active
        ? durations.take(i).fold<int>(0, (sum, n) => sum + n) +
              (durations[i] - remaining).clamp(0, durations[i])
        : 0;
    final percent = total == 0 ? 0 : (completed * 100 / total).round();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (total > 0) ...[
          Semantics(
            label: context.tr('Service progress'),
            value: '$percent%',
            child: ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: SizedBox(
                height: 10,
                child: Row(
                  children: [
                    for (var j = 0; j < durations.length; j++)
                      if (durations[j] > 0)
                        Expanded(
                          flex: durations[j],
                          child: Padding(
                            padding: EdgeInsets.only(
                              right: j == durations.length - 1 ? 0 : 2,
                            ),
                            child: ColoredBox(
                              color: context.line,
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: FractionallySizedBox(
                                  widthFactor: j < i
                                      ? 1
                                      : j == i
                                      ? (1 - remaining / durations[j]).clamp(
                                          0,
                                          1,
                                        )
                                      : 0,
                                  child: ColoredBox(
                                    color: j == i
                                        ? context.mint
                                        : context.accent,
                                    child: const SizedBox.expand(),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 10),
        ],
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          spacing: 8,
          runSpacing: 4,
          children: [
            Text(
              total == 0
                  ? context.tr('Untimed')
                  : '$percent% · ${formatDuration(total)}',
              style: _type(14, color: context.muted),
            ),
            if (total > 0)
              Text(
                '$caption $displayTime',
                style: _type(14, color: context.muted, weight: FontWeight.w600),
              ),
          ],
        ),
      ],
    );
  }
}

class _VenueNetwork extends StatefulWidget {
  const _VenueNetwork({this.ssid, required this.detail});

  /// A network that the kiosk found, or null to type its name.
  final String? ssid;
  final String detail;
  @override
  State<_VenueNetwork> createState() => _VenueNetworkState();
}

class _VenueNetworkState extends State<_VenueNetwork> {
  late final name = TextEditingController(text: widget.ssid);
  final password = TextEditingController();
  bool hidden = true;
  @override
  void dispose() {
    name.dispose();
    password.dispose();
    super.dispose();
  }

  bool get ready =>
      name.text.trim().isNotEmpty &&
      (widget.ssid == null || password.text.isNotEmpty);
  void submit() {
    if (ready) Navigator.pop(context, (name.text, password.text));
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Text(context.tr(widget.detail)),
      const SizedBox(height: 12),
      if (widget.ssid == null) ...[
        TextField(
          controller: name,
          autocorrect: false,
          enableSuggestions: false,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(labelText: context.tr('Wi-Fi name')),
        ),
        const SizedBox(height: 12),
      ],
      TextField(
        controller: password,
        autofocus: widget.ssid != null,
        obscureText: hidden,
        autocorrect: false,
        enableSuggestions: false,
        onChanged: (_) => setState(() {}),
        onSubmitted: (_) => submit(),
        decoration: InputDecoration(
          labelText: context.tr(
            widget.ssid == null
                ? 'Wi-Fi password (optional)'
                : 'Wi-Fi password',
          ),
          suffixIcon: IconButton(
            tooltip: context.tr(hidden ? 'Show password' : 'Hide password'),
            onPressed: () => setState(() => hidden = !hidden),
            icon: Icon(
              hidden
                  ? Icons.visibility_outlined
                  : Icons.visibility_off_outlined,
            ),
          ),
        ),
      ),
      const SizedBox(height: 16),
      FilledButton(
        onPressed: ready ? submit : null,
        child: Text(context.tr('Connect kiosk to Wi-Fi')),
      ),
    ],
  );
}

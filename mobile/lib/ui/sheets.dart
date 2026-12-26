part of '../main.dart';

class _Option extends StatelessWidget {
  const _Option({
    required this.title,
    required this.icon,
    required this.onTap,
    this.detail,
    this.tip,
    this.highlight = false,
    this.destructive = false,
    this.trailing = Icons.chevron_right_rounded,
  });
  final String title;
  final String? detail, tip;
  final IconData icon, trailing;
  final VoidCallback? onTap;
  final bool highlight, destructive;
  @override
  Widget build(BuildContext context) {
    final tone = destructive
        ? context.rose
        : highlight
        ? context.mint
        : context.accent;
    final row = Semantics(
      button: true,
      enabled: onTap != null,
      child: Material(
        color: highlight ? context.layer : context.panel,
        borderRadius: BorderRadius.circular(16),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 15),
            child: Row(
              children: [
                Icon(icon, color: tone, size: 22),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: _type(
                          16,
                          color: destructive || highlight
                              ? tone
                              : context.paper,
                          weight: FontWeight.w600,
                        ),
                      ),
                      if (detail != null)
                        Text(detail!, style: _type(14, color: context.muted)),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  highlight ? Icons.check_rounded : trailing,
                  size: 22,
                  color: highlight ? tone : context.muted,
                ),
              ],
            ),
          ),
        ),
      ),
    );
    return tip == null ? row : Tooltip(message: tip!, child: row);
  }
}

Future<T?> _sheet<T>(
  BuildContext context,
  String title,
  Widget body, {
  bool literalTitle = false,
}) => showModalBottomSheet<T>(
  sheetAnimationStyle: MediaQuery.disableAnimationsOf(context)
      ? AnimationStyle.noAnimation
      : null,
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  constraints: const BoxConstraints(maxWidth: 580),
  builder: (context) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
    child: SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const SizedBox(width: 8),
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      literalTitle ? title : context.tr(title),
                      style: _type(24, weight: FontWeight.w700, spacing: -.6),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: context.tr('Close'),
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () => Navigator.pop(context),
                ),
              ],
            ),
            const SizedBox(height: 14),
            body,
          ],
        ),
      ),
    ),
  ),
);

Future<bool> _confirm(
  BuildContext context,
  String title,
  String text, {
  required String action,
  bool destructive = false,
}) async =>
    await showDialog<bool>(
      animationStyle: MediaQuery.disableAnimationsOf(context)
          ? AnimationStyle.noAnimation
          : null,
      context: context,
      builder: (context) => AlertDialog(
        scrollable: true,
        insetPadding: const EdgeInsets.all(18),
        title: Text(context.tr(title)),
        content: Text(context.tr(text), style: _type(16, color: context.muted)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(context.tr('Cancel')),
          ),
          FilledButton(
            style: destructive
                ? FilledButton.styleFrom(backgroundColor: context.rose)
                : null,
            onPressed: () => Navigator.pop(context, true),
            child: Text(context.tr(action)),
          ),
        ],
      ),
    ) ==
    true;

String _date(BuildContext context, dynamic input) {
  final date = DateTime.tryParse(input.toString())?.toLocal();
  if (date == null) return input.toString();
  return '${MaterialLocalizations.of(context).formatMediumDate(date)} · ${TimeOfDay.fromDateTime(date).format(context)} ${date.timeZoneName}';
}

Future<void> _timingMode(
  BuildContext context,
  app.TimerController c,
  TimerSnapshot timer,
) async {
  final choice = await _sheet<Json>(
    context,
    'Countdown mode',
    Builder(
      builder: (sheet) => Column(
        children: [
          _Option(
            title: sheet.tr('Full item length'),
            detail: sheet.tr('Give each item its full planned duration.'),
            icon: Icons.timer_outlined,
            highlight: !timer.anchoredTiming && !timer.scheduled,
            onTap: () => Navigator.pop(sheet, {'mode': 'duration'}),
          ),
          for (final time in timer.times)
            _Option(
              title: sheet.tr('End item on time'),
              detail: _date(sheet, time['startsAt']),
              icon: Icons.schedule_rounded,
              highlight:
                  !timer.scheduled &&
                  timer.anchoredTiming &&
                  timer.data['planTimeId'] == time['id'],
              onTap: () => Navigator.pop(sheet, {
                'mode': 'schedule',
                'timeId': time['id'],
              }),
            ),
          Text(
            sheet.tr(
              'Advance items manually. Planned deadlines stay fixed even when you start late or pause.',
            ),
            style: _type(14, color: sheet.muted),
          ),
        ],
      ),
    ),
  );
  if (choice != null && context.mounted) {
    await c.command('timingMode', choice);
  }
}

Future<void> _schedule(
  BuildContext context,
  app.TimerController c,
  TimerSnapshot timer,
) async {
  final choice = await _sheet<Json>(
    context,
    'Follow scheduled time',
    Builder(
      builder: (sheet) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 14),
            child: Text(
              context.tr(
                'Choose a start time to advance through timed items automatically.',
              ),
              style: _type(16, color: context.muted),
            ),
          ),
          for (final time in timer.times)
            _Option(
              title: switch (time['timeType']) {
                'service' ||
                'rehearsal' ||
                'other' => context.tr(time['timeType']),
                _ => time['timeType']?.toString() ?? context.tr('Service'),
              },
              detail: _date(context, time['startsAt']),
              icon: Icons.schedule_rounded,
              highlight: timer.data['schedule'] == time['id'],
              onTap: timer.data['schedule'] == time['id']
                  ? null
                  : () => Navigator.pop(sheet, time),
            ),
        ],
      ),
    ),
  );
  if (choice == null || !context.mounted) return;
  if (await _confirm(
        context,
        'Follow schedule?',
        context.phrase(
          'The countdown will follow the plan starting {time}. This replaces the current countdown.',
          {'time': _date(context, choice['startsAt'])},
        ),
        action: 'Follow',
      ) &&
      context.mounted) {
    await c.command('schedule', {'timeId': choice['id']});
  }
}

Future<void> _services(BuildContext context, app.TimerController c) async {
  if (c.timer?.needsControl == true) return;
  await c.refreshServices();
  while (c.page == app.Page.timer && c.message == null) {
    if (!context.mounted) return;
    final choice = await _sheet<String>(
      context,
      'Choose service',
      _PlanPicker(
        c.services,
        loadedId: c.timer?.data['id'],
        sample: c.demoMode || c.demoKiosk,
      ),
    );
    if (choice == null || !context.mounted || c.page != app.Page.timer) return;
    if (choice == '+') {
      final plans = await c.importablePlans();
      if (!context.mounted || plans == null || c.page != app.Page.timer) return;
      final id = await _sheet<String>(
        context,
        'Upcoming plans',
        _PlanPicker(plans, importing: true, sample: c.demoMode || c.demoKiosk),
      );
      if (!context.mounted || id == null || c.page != app.Page.timer) return;
      await c.importPlan(id);
      continue;
    }
    final service = c.services
        .where((s) => s['id'].toString() == choice)
        .firstOrNull;
    if (service != null && c.supportsProduction && !c.demoMode) {
      final preview = await c.previewPlan(choice);
      if (!context.mounted || preview == null) return;
      final action = await _reviewPlan(context, preview);
      if (!context.mounted) return;
      if (action == 'rehearse') {
        context.session.startRehearsal(preview);
      }
      if (action == 'load') {
        await c.command('load', {'id': choice, 'planHash': preview.hash});
      }
      if (action == 'reminder' && context.mounted) {
        await _sheet<void>(
          context,
          'Service reminders',
          _Reminders(c, preview: preview),
        );
      }
      return;
    }
    if (service != null &&
        await _confirm(
          context,
          context.phrase('Load {name}?', {'name': service['name']}),
          'The first item will appear paused on the TV, replacing the current countdown.',
          action: 'Load',
        ) &&
        context.mounted) {
      await c.command('load', {'id': choice});
    }
    return;
  }
}

Future<void> _settings(BuildContext context, app.TimerController c) async {
  final action = await _sheet<String>(
    context,
    'Settings',
    Builder(
      builder: (sheet) => Column(
        children: [
          if (c.canAdminister && !c.demoMode && c.timer?.control != null)
            ListenableBuilder(
              listenable: c,
              builder: (context, _) {
                final control = c.timer?.control;
                if (!c.canAdminister || control == null) {
                  return const SizedBox();
                }
                return SwitchListTile(
                  title: Text(context.tr('One controller at a time')),
                  subtitle: Text(
                    context.tr(
                      'Operators must take control before running the timer.',
                    ),
                  ),
                  value: control.enabled,
                  onChanged: c.canUseOperatorControls
                      ? (enabled) {
                          Navigator.pop(sheet);
                          unawaited(
                            c.changeControl(
                              control,
                              enabled ? 'enable' : 'disable',
                            ),
                          );
                        }
                      : null,
                );
              },
            ),
          for (final (id, title, icon) in [
            if (!context.restricted &&
                !c.reconnecting &&
                c.timer?.items.isNotEmpty == true) ...[
              ('displaySettings', 'Display settings', Icons.tune_rounded),
              ('display', 'Show on TV', Icons.tv_rounded),
              ('idle', 'Show idle screen', Icons.bedtime_outlined),
            ],
            ('preferences', 'App preferences', Icons.settings_outlined),
            ('production', 'Production tools', Icons.dashboard_outlined),
            ('diagnostics', 'Connection details', Icons.network_check_rounded),
            if (!c.demoMode && !context.restricted)
              ('identify', 'Identify TV', Icons.verified_outlined),
            if (c.demoMode && !context.restricted)
              ('practice', 'Practice pairing', Icons.phonelink_setup_rounded),
            if (c.demoMode) ('exit', 'Exit demo', Icons.close_rounded),
            if (!c.demoMode) ...[
              ('switch', 'Switch kiosk', Icons.swap_horiz_rounded),
              ('logout', 'Sign out', Icons.logout_rounded),
            ],
          ]) ...[
            if (id == 'switch') Divider(color: context.line),
            _Option(
              title: context.tr(title),
              icon: icon,
              destructive: id == 'logout',
              onTap: () => Navigator.pop(sheet, id),
            ),
          ],
        ],
      ),
    ),
  );
  if (!context.mounted || c.page != app.Page.timer || action == null) return;
  switch (action) {
    case 'production':
      await _productionHub(context, c);
    case 'preferences':
      await _preferences(context, c);
    case 'diagnostics':
      await _diagnostics(context, c);
    case 'practice':
      await c.practicePairing();
    case 'exit':
      context.session.toggleDemo();
    case 'displaySettings':
      final t = c.timer;
      if (t == null) return;
      final settings = await _sheet<Json>(
        context,
        'Display settings',
        _Display(t),
      );
      if (settings != null && context.mounted) {
        await c.command('settings', settings);
      }
    case 'display':
      await c.command('display');
    case 'idle':
      if (await _confirm(
            context,
            'Clear the timer?',
            'The countdown will stop and the TV will return to the idle screen.',
            action: 'Clear timer',
            destructive: true,
          ) &&
          context.mounted) {
        await c.idle();
      }
    case 'identify':
      if (c.selected case final kiosk?) {
        await _pair(context, c, kiosk, identify: true);
      }
    case 'switch':
      await c.findKiosks();
    case 'logout':
      await c.logout();
  }
}

class _Display extends StatefulWidget {
  const _Display(this.timer);
  final TimerSnapshot timer;
  @override
  State<_Display> createState() => _DisplayState();
}

class _DisplayState extends State<_Display> {
  late final warning = TextEditingController(
    text: widget.timer.warning.toString(),
  );
  late bool showNext = widget.timer.showNext;
  String? error;
  @override
  void dispose() {
    warning.dispose();
    super.dispose();
  }

  void submit() {
    final seconds = int.tryParse(warning.text);
    if (seconds == null || seconds < 0 || seconds > 3600) {
      setState(() => error = context.tr('Enter 0–3600 seconds.'));
      return;
    }
    Navigator.pop(context, {'seconds': seconds, 'showNext': showNext});
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: warning,
        keyboardType: TextInputType.number,
        onSubmitted: (_) => submit(),
        decoration: InputDecoration(
          fillColor: context.ink,
          labelText: context.tr('Warning in seconds'),
          helperText: context.tr(
            'Highlight the countdown with this much time left (0–3600).',
          ),
          errorText: error,
        ),
      ),
      const SizedBox(height: 12),
      SwitchListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 6),
        title: Text(context.tr('Show next item')),
        value: showNext,
        onChanged: (value) => setState(() => showNext = value),
      ),
      const SizedBox(height: 20),
      FilledButton(onPressed: submit, child: Text(context.tr('Save'))),
    ],
  );
}

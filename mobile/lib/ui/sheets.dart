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
        ? _rose
        : highlight
        ? _mint
        : _accent;
    final row = Semantics(
      button: true,
      enabled: onTap != null,
      child: Material(
        color: highlight ? _layer : _panel,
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
                          color: destructive || highlight ? tone : _paper,
                          weight: FontWeight.w600,
                        ),
                      ),
                      if (detail != null)
                        Text(detail!, style: _type(14, color: _muted)),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  highlight ? Icons.check_rounded : trailing,
                  size: 22,
                  color: highlight ? tone : _muted,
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
  Widget body,
) => showModalBottomSheet<T>(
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
                      title,
                      style: _type(24, weight: FontWeight.w700, spacing: -.6),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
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
      context: context,
      builder: (context) => AlertDialog(
        scrollable: true,
        insetPadding: const EdgeInsets.all(18),
        title: Text(title),
        content: Text(text, style: _type(16, color: _muted)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: destructive
                ? FilledButton.styleFrom(backgroundColor: _rose)
                : null,
            onPressed: () => Navigator.pop(context, true),
            child: Text(action),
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
              'Choose a start time to advance through timed items automatically.',
              style: _type(16, color: _muted),
            ),
          ),
          for (final time in timer.times)
            _Option(
              title: time['timeType']?.toString() ?? 'Service',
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
        'The countdown will follow the plan starting ${_date(context, choice['startsAt'])}. This replaces the current countdown.',
        action: 'Follow',
      ) &&
      context.mounted) {
    await c.command('schedule', {'timeId': choice['id']});
  }
}

Future<void> _services(BuildContext context, app.TimerController c) async {
  await c.refreshServices();
  while (c.page == app.Page.timer && c.message == null) {
    if (!context.mounted) return;
    final choice = await _sheet<String>(
      context,
      'Choose service',
      Builder(
        builder: (sheet) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            FilledButton.icon(
              onPressed: () => Navigator.pop(sheet, '+'),
              icon: const Icon(Icons.add_rounded),
              label: const Text(
                'Import from Planning Center',
                textAlign: TextAlign.center,
              ),
            ),
            const SizedBox(height: 14),
            if (c.services.isEmpty)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  'No saved services yet. Import a plan to get started.',
                  style: _type(16, color: _muted),
                ),
              ),
            for (final service in c.services)
              _Option(
                title: service['name']?.toString() ?? 'Untitled service',
                icon: Icons.event_note_rounded,
                detail: service['id'] == c.timer?.data['id'] ? 'Loaded' : null,
                onTap: () => Navigator.pop(sheet, service['id'].toString()),
              ),
          ],
        ),
      ),
    );
    if (choice == null || !context.mounted || c.page != app.Page.timer) return;
    if (choice == '+') {
      final plans = await c.importablePlans();
      if (!context.mounted || plans == null || c.page != app.Page.timer) return;
      final id = await _sheet<String>(
        context,
        'Upcoming plans',
        Builder(
          builder: (sheet) => Column(
            children: [
              if (plans.isEmpty)
                Padding(
                  padding: const EdgeInsets.all(12),
                  child: Text(
                    'No new upcoming plans.',
                    style: _type(16, color: _muted),
                  ),
                ),
              for (final plan in plans)
                _Option(
                  icon: Icons.event_available_rounded,
                  title: plan['typeName']?.toString() ?? 'Service',
                  detail: (plan['shortDates'] ?? plan['sortDate'])?.toString(),
                  trailing: Icons.add_rounded,
                  onTap: () => Navigator.pop(sheet, plan['id'].toString()),
                ),
            ],
          ),
        ),
      );
      if (!context.mounted || id == null || c.page != app.Page.timer) return;
      await c.importPlan(id);
      continue;
    }
    final service = c.services
        .where((s) => s['id'].toString() == choice)
        .firstOrNull;
    if (service != null &&
        await _confirm(
          context,
          'Load ${service['name']}?',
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
          for (final (id, title, icon) in [
            if (c.timer?.items.isNotEmpty == true) ...[
              ('displaySettings', 'Display settings', Icons.tune_rounded),
              ('display', 'Show on TV', Icons.tv_rounded),
              ('idle', 'Show idle screen', Icons.bedtime_outlined),
            ],
            ('identify', 'Identify TV', Icons.verified_outlined),
            ('switch', 'Switch kiosk', Icons.swap_horiz_rounded),
            ('logout', 'Sign out', Icons.logout_rounded),
          ]) ...[
            if (id == 'switch') const Divider(color: _line),
            _Option(
              title: title,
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
      setState(() => error = 'Enter 0–3600 seconds.');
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
          fillColor: _ink,
          labelText: 'Warning in seconds',
          helperText:
              'Highlight the countdown with this much time left (0–3600).',
          errorText: error,
        ),
      ),
      const SizedBox(height: 12),
      SwitchListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 6),
        title: const Text('Show next item'),
        value: showNext,
        onChanged: (value) => setState(() => showNext = value),
      ),
      const SizedBox(height: 20),
      FilledButton(onPressed: submit, child: const Text('Save')),
    ],
  );
}

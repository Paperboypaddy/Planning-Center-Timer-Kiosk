part of '../main.dart';

String _actorName(BuildContext context, Json event) {
  final actor = event['actor'] as Map?;
  return actor?['local'] == true
      ? context.tr('This kiosk')
      : actor?['username']?.toString() ?? '';
}

void _feedbackNotice(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text(context.tr(text))));
}

Future<void> _productionHub(BuildContext context, app.TimerController c) async {
  final choice = await _sheet<String>(
    context,
    'Production tools',
    Builder(
      builder: (sheet) => Column(
        children: [
          if (!c.demoMode)
            _Option(
              title: context.tr('Multi-kiosk dashboard'),
              icon: Icons.dashboard_outlined,
              onTap: () => Navigator.pop(sheet, 'dashboard'),
            ),
          if (c.page == app.Page.timer)
            _Option(
              title: context.tr('Pre-service checklist'),
              icon: Icons.checklist_rounded,
              onTap: () => Navigator.pop(sheet, 'checklist'),
            ),
          if (c.supportsProduction && !c.demoMode) ...[
            _Option(
              title: context.tr('Service history'),
              icon: Icons.analytics_outlined,
              onTap: () => Navigator.pop(sheet, 'history'),
            ),
            _Option(
              title: context.tr('Operator activity'),
              icon: Icons.history_rounded,
              onTap: () => Navigator.pop(sheet, 'events'),
            ),
            if (c.canAdminister)
              _Option(
                title: context.tr('Operator accounts'),
                icon: Icons.manage_accounts_outlined,
                onTap: () => Navigator.pop(sheet, 'accounts'),
              ),
            if (c.supportsPcoSignIn && c.canAdminister)
              _Option(
                title: context.tr(
                  c.pcoConnected
                      ? 'Disconnect Planning Center'
                      : 'Sign in to Planning Center',
                ),
                icon: Icons.link_rounded,
                onTap: () => Navigator.pop(sheet, 'pco'),
              ),
            if (c.canOperate)
              _Option(
                title: context.tr('Show pairing QR'),
                icon: Icons.qr_code_rounded,
                onTap: () => Navigator.pop(sheet, 'qr'),
              ),
          ],
          _Option(
            title: context.tr('Service reminders'),
            icon: Icons.notifications_active_outlined,
            onTap: () => Navigator.pop(sheet, 'reminders'),
          ),
          _Option(
            title: context.tr('Control layout'),
            icon: Icons.tune_rounded,
            onTap: () => Navigator.pop(sheet, 'layout'),
          ),
          _Option(
            title: context.tr('Watch and lock screen'),
            icon: Icons.watch_outlined,
            onTap: () => Navigator.pop(sheet, 'surfaces'),
          ),
          _Option(
            title: context.tr('Keyboard shortcuts'),
            icon: Icons.keyboard_rounded,
            onTap: () => Navigator.pop(sheet, 'shortcuts'),
          ),
          _Option(
            title: context.tr('Export diagnostics'),
            icon: Icons.ios_share_rounded,
            onTap: () => Navigator.pop(sheet, 'export'),
          ),
        ],
      ),
    ),
  );
  if (!context.mounted) return;
  switch (choice) {
    case 'pco':
      if (c.pcoConnected) {
        if (await _confirm(
              context,
              'Disconnect Planning Center?',
              'You can keep controlling the loaded timer. Sign in again to import or load another plan.',
              action: 'Disconnect',
            ) &&
            context.mounted) {
          if (await c.disconnectPlanningCenter() && context.mounted) {
            _feedbackNotice(context, 'Planning Center disconnected.');
          }
        }
      } else {
        await _planningCenterSignIn(context, c);
      }
    case 'dashboard':
      await _dashboard(context, c);
    case 'checklist':
      await _sheet<void>(context, 'Pre-service checklist', _Preflight(c));
    case 'history':
      await _history(context, c);
    case 'events':
      await _events(context, c);
    case 'accounts':
      await _accounts(context, c);
    case 'qr':
      await c.showPairingQr();
      if (context.mounted && c.message == null) {
        _feedbackNotice(context, 'Pairing QR shown for 60 seconds.');
      }
    case 'reminders':
      await _sheet<void>(context, 'Service reminders', _Reminders(c));
    case 'layout':
      await _sheet<void>(context, 'Control layout', const _ControlLayout());
    case 'surfaces':
      await _sheet<void>(
        context,
        'Watch and lock screen',
        const _CompanionSettings(),
      );
    case 'shortcuts':
      await _sheet<void>(context, 'Keyboard shortcuts', const _ShortcutGuide());
    case 'export':
      try {
        await context.prefs.productionPlatform.shareDiagnostics(
          c.diagnosticReport(),
        );
      } catch (_) {
        if (context.mounted) {
          _feedbackNotice(context, 'Could not open the share sheet.');
        }
      }
    default:
      break;
  }
}

Future<void> _dashboard(BuildContext context, app.TimerController c) async {
  final id = await _sheet<String>(
    context,
    'Multi-kiosk dashboard',
    _Dashboard(c),
  );
  if (id == null || !context.mounted) return;
  final saved = c.saved[id];
  if (saved == null) return;
  try {
    final kiosk = await c.api.inspect(saved.address, saved.name);
    if (kiosk.id != saved.id) {
      if (context.mounted) {
        _feedbackNotice(context, 'Kiosk identity has changed. Pair again.');
      }
      return;
    }
    if (context.mounted) await c.select(kiosk);
  } catch (_) {
    if (context.mounted) _feedbackNotice(context, 'Kiosk unavailable');
  }
}

class _Dashboard extends StatefulWidget {
  const _Dashboard(this.c);
  final app.TimerController c;
  @override
  State<_Dashboard> createState() => _DashboardState();
}

class _DashboardState extends State<_Dashboard> with WidgetsBindingObserver {
  Timer? ticker;
  bool refreshing = false, active = true;
  String group = '';
  int ticks = 0;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refresh());
    ticker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted || !active) return;
      setState(() {
        ticks++;
      });
      if (ticks % 4 == 0) unawaited(_refresh());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    active = state == AppLifecycleState.resumed;
    if (active) unawaited(_refresh());
  }

  Future<void> _refresh() async {
    if (refreshing || !active) return;
    refreshing = true;
    try {
      await widget.c.refreshDashboard();
    } finally {
      if (mounted) setState(() => refreshing = false);
    }
  }

  @override
  void dispose() {
    ticker?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.c, prefs = context.prefs;
    final groups = {
      for (final id in c.saved.keys)
        if (prefs.kioskGroup(id).isNotEmpty) prefs.kioskGroup(id),
    };
    final devices = c.saved.values
        .where((entry) => group.isEmpty || prefs.kioskGroup(entry.id) == group)
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                '${c.overviews.values.where((row) => row.online).length}/${c.saved.length} ${context.tr('kiosks online')}',
              ),
            ),
            IconButton(
              onPressed: refreshing ? null : _refresh,
              tooltip: context.tr('Refresh'),
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        if (groups.isNotEmpty)
          DropdownButton<String>(
            isExpanded: true,
            value: groups.contains(group) ? group : '',
            onChanged: (value) => setState(() => group = value ?? ''),
            items: [
              DropdownMenuItem(
                value: '',
                child: Text(context.tr('All groups')),
              ),
              for (final value in groups)
                DropdownMenuItem(value: value, child: Text(value)),
            ],
          ),
        if (devices.isEmpty)
          Text(context.tr('Pair at least one kiosk to monitor it here.')),
        for (final entry in devices) ...[
          _DashboardCard(
            entry: entry,
            overview: c.overviews[entry.id],
            open: () => Navigator.pop(context, entry.id),
          ),
          const SizedBox(height: 10),
        ],
      ],
    );
  }
}

class _DashboardCard extends StatelessWidget {
  const _DashboardCard({
    required this.entry,
    required this.overview,
    required this.open,
  });
  final SavedKiosk entry;
  final KioskOverview? overview;
  final VoidCallback open;
  @override
  Widget build(BuildContext context) {
    final t = overview?.snapshot;
    final name = context.prefs.kioskName(entry.id, entry.name);
    final group = context.prefs.kioskGroup(entry.id);
    return Material(
      color: context.panel,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        onTap: open,
        borderRadius: BorderRadius.circular(18),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      name,
                      style: _type(17, weight: FontWeight.w700),
                    ),
                  ),
                  Icon(
                    overview?.online == true
                        ? Icons.circle
                        : Icons.circle_outlined,
                    size: 12,
                    color: overview?.online == true
                        ? context.mint
                        : context.amber,
                  ),
                ],
              ),
              if (group.isNotEmpty)
                Text(group, style: _type(13, color: context.muted)),
              if (t != null) ...[
                const SizedBox(height: 8),
                Text(t.hasTitleLabel ? context.tr(t.title) : t.title),
                Text(
                  formatDuration((t.remaining() / 1000).ceil()),
                  style: _type(
                    36,
                    weight: FontWeight.w700,
                    color: t.held ? context.rose : context.accent,
                  ),
                ),
                Text(
                  context.tr(
                    t.held
                        ? 'Emergency hold'
                        : t.running
                        ? 'Running'
                        : 'Paused',
                  ),
                  style: _type(13, color: context.muted),
                ),
              ] else
                Text(
                  context.tr(overview?.error ?? 'Connecting…'),
                  style: _type(14, color: context.muted),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Preflight extends StatefulWidget {
  const _Preflight(this.c);
  final app.TimerController c;
  @override
  State<_Preflight> createState() => _PreflightState();
}

class _PreflightState extends State<_Preflight> {
  PlanPreview? plan;
  bool checked = false;
  @override
  Widget build(BuildContext context) {
    final c = widget.c;
    return ListenableBuilder(
      listenable: c,
      builder: (context, _) {
        final t = c.timer;
        final times = t?.times ?? [];
        final scheduled = times
            .where(
              (time) =>
                  time['id'] == (t?.data['schedule'] ?? t?.data['planTimeId']),
            )
            .firstOrNull;
        final start = scheduled ?? times.firstOrNull;
        Widget row(
          String name,
          bool ok,
          String detail, {
          bool literal = false,
        }) => ListTile(
          contentPadding: EdgeInsets.zero,
          leading: Icon(
            ok ? Icons.check_circle_outline : Icons.warning_amber_rounded,
            color: ok ? context.mint : context.amber,
          ),
          title: Text(context.tr(name)),
          subtitle: Text(literal ? detail : context.tr(detail)),
        );
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            row(
              'Kiosk connection',
              !c.reconnecting && c.lastSynchronized != null,
              c.reconnecting
                  ? 'Reconnect to the kiosk.'
                  : 'Kiosk communication available.',
            ),
            row(
              'TV connection',
              t?.connected == true,
              t?.connected == true
                  ? 'TV is connected.'
                  : 'Check the kiosk display connection.',
            ),
            row(
              'Service plan',
              t?.items.isNotEmpty == true,
              t?.items.isNotEmpty == true ? t!.name : 'Load a service first.',
              literal: t?.items.isNotEmpty == true,
            ),
            row(
              'Scheduled start',
              start != null,
              start != null
                  ? _date(context, start['startsAt'])
                  : 'No scheduled start available.',
            ),
            if (c.supportsProduction &&
                !c.demoMode &&
                c.canOperate &&
                t?.data['id'] != null) ...[
              row(
                'Plan freshness',
                checked && plan?.changed == false,
                !checked
                    ? 'Check for plan changes.'
                    : plan?.changed == true
                    ? 'Planning Center plan has changed.'
                    : plan == null
                    ? 'Could not verify the plan.'
                    : 'Loaded plan matches Planning Center.',
              ),
              OutlinedButton(
                onPressed: c.busy
                    ? null
                    : () async {
                        final result = await c.previewPlan(
                          t!.data['id'].toString(),
                        );
                        if (mounted) {
                          setState(() {
                            plan = result;
                            checked = true;
                          });
                        }
                      },
                child: Text(context.tr('Check for plan changes')),
              ),
            ],
          ],
        );
      },
    );
  }
}

Future<void> _editKioskLabel(BuildContext context, SavedKiosk saved) async {
  final existing = context.prefs.kioskLabels[saved.id];
  final value = await _sheet<KioskLabel>(
    context,
    'Kiosk name and group',
    _KioskLabelEditor(existing ?? const KioskLabel(), saved.name),
  );
  if (context.mounted && value != null) {
    await context.prefs.setKioskLabel(saved.id, value);
  }
}

class _KioskLabelEditor extends StatefulWidget {
  const _KioskLabelEditor(this.label, this.fallback);
  final KioskLabel label;
  final String fallback;
  @override
  State<_KioskLabelEditor> createState() => _KioskLabelEditorState();
}

class _KioskLabelEditorState extends State<_KioskLabelEditor> {
  late final name = TextEditingController(text: widget.label.name),
      group = TextEditingController(text: widget.label.group);
  @override
  void dispose() {
    name.dispose();
    group.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: name,
        maxLength: 60,
        decoration: InputDecoration(
          labelText: context.tr('Custom name'),
          hintText: widget.fallback,
        ),
      ),
      TextField(
        controller: group,
        maxLength: 60,
        decoration: InputDecoration(labelText: context.tr('Campus or group')),
      ),
      FilledButton(
        onPressed: () => Navigator.pop(
          context,
          KioskLabel(name: name.text.trim(), group: group.text.trim()),
        ),
        child: Text(context.tr('Save')),
      ),
    ],
  );
}

Future<void> _planningCenterSignIn(
  BuildContext context,
  app.TimerController c,
) async {
  // Unlocking recreates the navigator and disposes the original button.
  final owner = context.findAncestorStateOfType<_ServiceTimerAppState>();
  if (owner == null || !await c.connectPlanningCenter()) return;
  await WidgetsBinding.instance.endOfFrame;
  if (!owner.mounted || owner.controller != c || owner.settings.locked) return;
  final current = owner._navigator.currentContext;
  if (current != null && current.mounted && c.page == app.Page.timer) {
    await _services(current, c);
  }
}

Future<void> _scanPairingQr(BuildContext context, app.TimerController c) async {
  final value = await _sheet<String>(
    context,
    'Scan kiosk QR',
    const _QrReader(),
  );
  if (value == null || !context.mounted) return;
  if (value.startsWith('WIFI:')) {
    _feedbackNotice(
      context,
      'This code joins the setup Wi-Fi of the kiosk. Scan it with the camera app of this phone, then scan the second code here.',
    );
    return;
  }
  try {
    final scanned = PairingLocator.parse(value);
    if (!await _confirmScanned(context, c, scanned)) return;
    final locator = await c.openScan(scanned);
    if (locator != null && context.mounted) {
      await _followLocator(context, c, locator);
    }
  } on FormatException catch (_) {
    if (context.mounted) _feedbackNotice(context, 'Invalid kiosk QR code.');
  }
}

/// Anyone can make a code. Before the app contacts a kiosk that the code would
/// set up, the person sees where it is and agrees.
Future<bool> _confirmScanned(
  BuildContext context,
  app.TimerController c,
  PairingLocator code,
) async {
  final setsUp =
      code.setupToken != null ||
      !c.saved.containsKey(code.id) &&
          (code.networkToken != null || code.bluetooth);
  if (!setsUp) return true;
  final where = [
    for (final address in code.addresses) '${address.host}:${address.port}',
    if (code.bluetooth) 'Bluetooth',
  ].join('\n');
  return _confirm(
    context,
    'Set up this kiosk?',
    '${context.tr('Continue only if this kiosk is yours and it is next to you.')}\n\n$where',
    action: 'Continue',
  );
}

/// Continues with a kiosk that can be reached: its administrator, or signing in.
Future<void> _followLocator(
  BuildContext context,
  app.TimerController c,
  PairingLocator locator,
) async {
  if (locator.setupToken != null || c.claiming) {
    await c.connectSetupLocator(locator);
  } else {
    final result = await c.verifyPairingLocator(locator);
    if (context.mounted && result != null) {
      if (c.saved.containsKey(result.id)) {
        await c.select(result, automatic: true);
      } else {
        await _pair(context, c, result, scanned: true);
      }
    }
  }
  c.leaveSetup();
}

class _QrReader extends StatefulWidget {
  const _QrReader();
  @override
  State<_QrReader> createState() => _QrReaderState();
}

class _QrReaderState extends State<_QrReader> {
  bool detected = false;
  final scanner = MobileScannerController(
    formats: const [BarcodeFormat.qrCode],
    detectionSpeed: DetectionSpeed.noDuplicates,
  );
  @override
  void dispose() {
    unawaited(scanner.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Text(
        context.tr('Scan the code on the kiosk screen.'),
        style: _type(15, color: context.muted),
      ),
      const SizedBox(height: 14),
      ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: SizedBox(
          height: 300,
          child: MobileScanner(
            controller: scanner,
            onDetect: (capture) {
              if (detected || capture.barcodes.isEmpty) return;
              final raw = capture.barcodes.first.rawValue;
              if (raw != null) {
                detected = true;
                Navigator.pop(context, raw);
              }
            },
          ),
        ),
      ),
    ],
  );
}

Future<String?> _reviewPlan(BuildContext context, PlanPreview plan) =>
    _sheet<String>(
      context,
      'Review service plan',
      Builder(
        builder: (sheet) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(plan.name, style: _type(22, weight: FontWeight.w700)),
            if (plan.loaded)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Text(
                  sheet.tr(
                    plan.changed
                        ? 'Planning Center plan changed since loading.'
                        : 'Plan matches loaded version.',
                  ),
                  style: _type(
                    15,
                    color: plan.changed ? sheet.amber : sheet.mint,
                  ),
                ),
              ),
            for (final item in plan.items)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(item['title']?.toString() ?? ''),
                trailing: Text(
                  formatDuration((item['seconds'] as num?)?.toInt() ?? 0),
                ),
              ),
            FilledButton(
              onPressed: () => Navigator.pop(sheet, 'load'),
              child: Text(sheet.tr('Load on TV')),
            ),
            OutlinedButton.icon(
              onPressed: () => Navigator.pop(sheet, 'rehearse'),
              icon: const Icon(Icons.play_circle_outline),
              label: Text(sheet.tr('Rehearse privately')),
            ),
            if (plan.times.isNotEmpty)
              TextButton.icon(
                onPressed: () => Navigator.pop(sheet, 'reminder'),
                icon: const Icon(Icons.notifications_active_outlined),
                label: Text(sheet.tr('Schedule reminder')),
              ),
          ],
        ),
      ),
    );

class _EmergencyHold extends StatelessWidget {
  const _EmergencyHold(this.c, this.t);
  final app.TimerController c;
  final TimerSnapshot t;

  @override
  Widget build(BuildContext context) {
    final allowed = t.held
        ? c.canSendProductionCommand
        : c.canUseOperatorControls;
    return OutlinedButton.icon(
      style: OutlinedButton.styleFrom(foregroundColor: context.rose),
      onPressed: !allowed
          ? null
          : () async {
              if (!t.held ||
                  await _confirm(
                    context,
                    'Release emergency hold?',
                    'Playback will remain paused until you start it.',
                    action: 'Release',
                  )) {
                await c.command(t.held ? 'releaseHold' : 'hold');
              }
            },
      icon: Icon(
        t.held ? Icons.play_circle_outline : Icons.pause_circle_outline,
      ),
      label: Text(
        context.tr(t.held ? 'Release emergency hold' : 'Emergency hold'),
      ),
    );
  }
}

class _ProductionControls extends StatelessWidget {
  const _ProductionControls(this.c, this.t);
  final app.TimerController c;
  final TimerSnapshot t;
  @override
  Widget build(BuildContext context) {
    final allowed = c.canSendProductionCommand;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (t.supportsTimingModes)
          _Option(
            title: context.tr('Countdown mode'),
            detail: context.tr(t.timingModeLabel),
            icon: Icons.timer_outlined,
            onTap: allowed && !t.held ? () => _timingMode(context, c, t) : null,
          ),
        if (t.held)
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: context.rose.withValues(alpha: .12),
              borderRadius: BorderRadius.circular(16),
            ),
            child: Text(
              context.tr('Emergency hold • Stand by'),
              style: _type(18, color: context.rose, weight: FontWeight.w700),
            ),
          ),
        if (t.stageCue case final cue?)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Text(
              '${context.tr('Stage cue')} · $cue',
              style: _type(16, color: context.accent),
            ),
          ),
        if (t.variance case final variance?)
          Builder(
            builder: (context) {
              final ms = (variance['varianceMs'] as num?)?.round() ?? 0;
              final date = DateTime.fromMillisecondsSinceEpoch(
                (variance['predictedFinishAt'] as num).toInt(),
              );
              return Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Text(
                  '${formatDuration((ms.abs() / 1000).round())} ${context.tr(ms > 0
                      ? 'behind schedule'
                      : ms < 0
                      ? 'ahead of schedule'
                      : 'on schedule')} · ${context.tr('Finish')} ${TimeOfDay.fromDateTime(date).format(context)}',
                  style: _type(
                    14,
                    color: ms > 0 ? context.amber : context.mint,
                  ),
                ),
              );
            },
          ),
        if (t.lastAction case final event?)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(
              '${_actorName(context, event)} · ${context.tr(event['action']?.toString() ?? '')}',
              style: _type(13, color: context.muted),
            ),
          ),
        if (c.canOperate) ...[
          if (t.control?.enabled != true) _EmergencyHold(c, t),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              OutlinedButton(
                onPressed: allowed && !t.held && !t.anchoredTiming
                    ? () => _exactDuration(context, c, t)
                    : null,
                child: Text(context.tr('Set duration')),
              ),
              OutlinedButton(
                onPressed: allowed && t.canUndo && !t.held
                    ? () async {
                        if (await _confirm(
                          context,
                          'Undo last action?',
                          'Restore the preceding timer state.',
                          action: 'Undo',
                        )) {
                          await c.command('undo');
                        }
                      }
                    : null,
                child: Text(context.tr('Undo')),
              ),
              OutlinedButton(
                onPressed: allowed ? () => _stageCue(context, c, t) : null,
                child: Text(context.tr('Stage cue')),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

Future<void> _exactDuration(
  BuildContext context,
  app.TimerController c,
  TimerSnapshot t,
) async {
  final seconds = await _sheet<int>(
    context,
    'Exact countdown duration',
    _DurationEntry((t.remaining() / 1000).round().clamp(0, 86400)),
  );
  if (seconds != null && context.mounted) {
    await c.command('duration', {'seconds': seconds});
  }
}

class _DurationEntry extends StatefulWidget {
  const _DurationEntry(this.current);
  final int current;
  @override
  State<_DurationEntry> createState() => _DurationEntryState();
}

class _DurationEntryState extends State<_DurationEntry> {
  late final hours = TextEditingController(
        text: (widget.current ~/ 3600).toString(),
      ),
      minutes = TextEditingController(
        text: (widget.current ~/ 60 % 60).toString().padLeft(2, '0'),
      ),
      seconds = TextEditingController(
        text: (widget.current % 60).toString().padLeft(2, '0'),
      );
  String? error;
  @override
  void dispose() {
    hours.dispose();
    minutes.dispose();
    seconds.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Row(
        children: [
          for (final (label, controller) in [
            ('Hours', hours),
            ('Minutes', minutes),
            ('Seconds', seconds),
          ])
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: TextField(
                  controller: controller,
                  keyboardType: TextInputType.number,
                  decoration: InputDecoration(labelText: context.tr(label)),
                ),
              ),
            ),
        ],
      ),
      if (error != null)
        Text(context.tr(error!), style: _type(14, color: context.rose)),
      const SizedBox(height: 16),
      FilledButton(
        onPressed: () {
          final h = int.tryParse(hours.text),
              m = int.tryParse(minutes.text),
              s = int.tryParse(seconds.text);
          if (h == null ||
              m == null ||
              s == null ||
              h < 0 ||
              m < 0 ||
              m >= 60 ||
              s < 0 ||
              s >= 60 ||
              h * 3600 + m * 60 + s > 86400) {
            setState(
              () => error = 'Enter a duration between zero and 24 hours.',
            );
            return;
          }
          Navigator.pop(context, h * 3600 + m * 60 + s);
        },
        child: Text(context.tr('Set countdown')),
      ),
    ],
  );
}

Future<void> _stageCue(
  BuildContext context,
  app.TimerController c,
  TimerSnapshot t,
) async {
  final cue = await _sheet<String>(context, 'Stage cue', _CueEntry(t.stageCue));
  if (cue != null && context.mounted) {
    await c.command(cue.isEmpty ? 'clearCue' : 'cue', {'text': cue});
  }
}

class _CueEntry extends StatefulWidget {
  const _CueEntry(this.cue);
  final String? cue;
  @override
  State<_CueEntry> createState() => _CueEntryState();
}

class _CueEntryState extends State<_CueEntry> {
  late final text = TextEditingController(text: widget.cue);
  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: text,
        maxLength: 180,
        maxLines: 3,
        decoration: InputDecoration(labelText: context.tr('Message to the TV')),
      ),
      FilledButton(
        onPressed: () => Navigator.pop(context, text.text.trim()),
        child: Text(context.tr('Send cue')),
      ),
      if (widget.cue != null)
        TextButton(
          onPressed: () => Navigator.pop(context, ''),
          child: Text(context.tr('Clear cue')),
        ),
    ],
  );
}

Future<void> _events(BuildContext context, app.TimerController c) async {
  final data = await c.productionRead('timer/events');
  if (data == null || !context.mounted) return;
  await _sheet<void>(
    context,
    'Operator activity',
    Column(
      children: [
        for (final event in jsonList(data['events']))
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.history),
            title: Text(context.tr(event['action']?.toString() ?? '')),
            subtitle: Text(
              '${_actorName(context, event)} · ${_displayTimestamp(context, event['at'])}',
            ),
          ),
        if (jsonList(data['events']).isEmpty)
          Text(context.tr('No operator activity yet.')),
      ],
    ),
  );
}

String _displayTimestamp(BuildContext context, dynamic value) {
  final date = value is num
      ? DateTime.fromMillisecondsSinceEpoch(value.toInt())
      : null;
  return date == null
      ? ''
      : '${MaterialLocalizations.of(context).formatShortDate(date)} ${TimeOfDay.fromDateTime(date).format(context)}';
}

Future<void> _history(BuildContext context, app.TimerController c) async {
  final data = await c.productionRead('timer/history');
  if (data == null || !context.mounted) return;
  final runs = [
    if (data['active'] is Map) Map<String, dynamic>.from(data['active'] as Map),
    ...jsonList(data['runs']),
  ];
  await _sheet<void>(
    context,
    'Service history',
    Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (runs.isEmpty) Text(context.tr('No service history yet.')),
        for (final run in runs)
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: Text(run['name']?.toString() ?? ''),
            subtitle: Text(
              '${_displayTimestamp(context, run['openedAt'])} · ${context.tr('Actual')} ${formatDuration(((run['actualMs'] as num? ?? 0) / 1000).round())}',
            ),
            children: [
              Text(
                '${context.tr('Planned')} ${formatDuration((run['plannedSeconds'] as num? ?? 0).round())} · ${context.tr('Variance')} ${((run['varianceMs'] as num? ?? 0) / 1000).round()} s',
              ),
              for (final item in jsonList(run['items']))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(item['title']?.toString() ?? ''),
                  subtitle: Text(
                    '${context.tr('Planned')} ${formatDuration((item['plannedSeconds'] as num? ?? 0).round())} · ${context.tr('Actual')} ${formatDuration(((item['actualMs'] as num? ?? 0) / 1000).round())}',
                  ),
                ),
            ],
          ),
      ],
    ),
  );
}

Future<void> _accounts(BuildContext context, app.TimerController c) async {
  while (context.mounted && c.canAdminister) {
    final data = await c.productionRead('operators');
    if (data == null || !context.mounted) return;
    final accounts = jsonList(data['accounts']);
    final selected = await _sheet<Json>(
      context,
      'Operator accounts',
      Builder(
        builder: (sheet) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final account in accounts)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.person_outline),
                title: Text(account['username'].toString()),
                subtitle: Text(sheet.tr(account['role'].toString())),
                trailing: account['primary'] == true
                    ? Text(sheet.tr('Primary administrator'))
                    : const Icon(Icons.edit_outlined),
                onTap: account['primary'] == true
                    ? null
                    : () => Navigator.pop(sheet, account),
              ),
            FilledButton.icon(
              onPressed: () => Navigator.pop(sheet, <String, dynamic>{}),
              icon: const Icon(Icons.person_add),
              label: Text(sheet.tr('Add operator')),
            ),
            // Absent while the kiosk belongs to no church.
            if (data['people'] is List) ...[
              const SizedBox(height: 24),
              Text(
                sheet.tr('Planning Center people'),
                style: Theme.of(sheet).textTheme.titleMedium,
              ),
              Text(
                sheet.tr(
                  "Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once.",
                ),
              ),
              _Access(name: sheet.tr('New people'), role: data['newPeople']),
              for (final person in jsonList(data['people']))
                _Access(
                  name: person['name'].toString(),
                  id: person['id'].toString(),
                  role: person['role'],
                  own: person['self'] == true,
                ),
            ],
          ],
        ),
      ),
    );
    if (selected == null || !context.mounted) return;
    if (selected['access'] case final String access) {
      await c.setAccess(selected['id'] as String?, access);
      continue;
    }
    final value = await _sheet<Json>(
      context,
      'Edit operator',
      _AccountEditor(selected),
    );
    if (value == null || !context.mounted) return;
    if (value['remove'] == true) {
      if (await _confirm(
        context,
        'Remove account?',
        'Existing sessions for this account will be revoked.',
        action: 'Remove',
        destructive: true,
      )) {
        await c.removeOperator(value['username'] as String);
      }
    } else {
      await c.saveOperator(
        username: value['username'] as String,
        role: value['role'] as String,
        password: value['password'] as String?,
      );
    }
  }
}

/// Chooses what a Planning Center person may do. Closes the sheet with the choice.
class _Access extends StatelessWidget {
  const _Access({
    required this.name,
    required this.role,
    this.id,
    this.own = false,
  });
  final String name;

  /// Null for people who have not signed in yet.
  final String? id;
  final Object? role;
  final bool own;

  @override
  Widget build(BuildContext context) => ListTile(
    contentPadding: EdgeInsets.zero,
    title: Text(name),
    subtitle: own ? Text(context.tr('You')) : null,
    trailing: DropdownButton<String>(
      value: role?.toString(),
      items: [
        // Nobody becomes an administrator without being chosen.
        for (final value in [
          if (id != null) 'admin',
          'operator',
          'viewer',
          'none',
        ])
          DropdownMenuItem(
            value: value,
            child: Text(context.tr(value == 'none' ? 'No access' : value)),
          ),
      ],
      onChanged: own
          ? null
          : (value) => Navigator.pop(context, <String, dynamic>{
              'id': id,
              'access': value,
            }),
    ),
  );
}

class _AccountEditor extends StatefulWidget {
  const _AccountEditor(this.account);
  final Json account;
  @override
  State<_AccountEditor> createState() => _AccountEditorState();
}

class _AccountEditorState extends State<_AccountEditor> {
  late final name = TextEditingController(
        text: widget.account['username']?.toString() ?? '',
      ),
      password = TextEditingController();
  late String role = widget.account['role']?.toString() ?? 'operator';
  @override
  void dispose() {
    name.dispose();
    password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: name,
        enabled: widget.account.isEmpty,
        decoration: InputDecoration(labelText: context.tr('Username')),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: password,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: context.tr(
            widget.account.isEmpty ? 'Password' : 'New password (optional)',
          ),
        ),
      ),
      DropdownButton<String>(
        isExpanded: true,
        value: role,
        items: const ['admin', 'operator', 'viewer']
            .map(
              (value) => DropdownMenuItem(
                value: value,
                child: Text(context.tr(value)),
              ),
            )
            .toList(),
        onChanged: (value) => setState(() => role = value ?? role),
      ),
      FilledButton(
        onPressed: () => Navigator.pop(context, {
          'username': name.text.trim(),
          'role': role,
          if (password.text.isNotEmpty) 'password': password.text,
        }),
        child: Text(context.tr('Save')),
      ),
      if (widget.account.isNotEmpty)
        TextButton(
          onPressed: () =>
              Navigator.pop(context, {'username': name.text, 'remove': true}),
          child: Text(context.tr('Remove account')),
        ),
    ],
  );
}

class _ControlLayout extends StatefulWidget {
  const _ControlLayout();
  @override
  State<_ControlLayout> createState() => _ControlLayoutState();
}

class _ControlLayoutState extends State<_ControlLayout> {
  @override
  Widget build(BuildContext context) {
    final prefs = context.prefs;
    return ListenableBuilder(
      listenable: prefs,
      builder: (context, _) {
        final panels = prefs.controlPanels;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              context.tr(
                'Essential playback and emergency hold remain available. Drag to reorder additional controls.',
              ),
            ),
            ReorderableListView(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              buildDefaultDragHandles: false,
              onReorderItem: (oldIndex, newIndex) {
                final next = List<ControlPanel>.of(panels);
                next.insert(newIndex, next.removeAt(oldIndex));
                unawaited(prefs.setControlLayout(next, prefs.hiddenPanels));
              },
              children: [
                for (var i = 0; i < panels.length; i++)
                  ListTile(
                    key: ValueKey(panels[i]),
                    leading: ReorderableDragStartListener(
                      index: i,
                      child: const Icon(Icons.drag_handle),
                    ),
                    title: Text(context.tr(panels[i].name)),
                    trailing: Switch(
                      value: !prefs.hiddenPanels.contains(panels[i]),
                      onChanged: panels[i] == ControlPanel.production
                          ? null
                          : (visible) {
                              final hidden = {...prefs.hiddenPanels};
                              if (visible) {
                                hidden.remove(panels[i]);
                              } else {
                                hidden.add(panels[i]);
                              }
                              unawaited(prefs.setControlLayout(panels, hidden));
                            },
                    ),
                  ),
              ],
            ),
            TextButton(
              onPressed: () => prefs.setControlLayout(ControlPanel.values, {}),
              child: Text(context.tr('Restore defaults')),
            ),
          ],
        );
      },
    );
  }
}

class _Reminders extends StatefulWidget {
  const _Reminders(this.c, {this.preview});
  final app.TimerController c;
  final PlanPreview? preview;
  @override
  State<_Reminders> createState() => _RemindersState();
}

class _RemindersState extends State<_Reminders> {
  int lead = 10;
  @override
  Widget build(BuildContext context) {
    final prefs = context.prefs, t = widget.c.timer;
    final times = widget.preview?.times ?? t?.times ?? [];
    final serviceName = widget.preview?.name ?? t?.name ?? 'Service';
    final serviceId = widget.preview?.id ?? t?.data['id'];
    return ListenableBuilder(
      listenable: prefs,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final reminder in prefs.reminders)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(reminder.title),
              subtitle: Text(
                _displayTimestamp(
                  context,
                  reminder.fireAt.millisecondsSinceEpoch,
                ),
              ),
              trailing: IconButton(
                tooltip: context.tr('Cancel reminder'),
                icon: const Icon(Icons.close),
                onPressed: () => prefs.cancelReminder(reminder.id),
              ),
            ),
          if (times.isEmpty)
            Text(
              context.tr(
                'Load a service with a scheduled start to add reminders.',
              ),
            )
          else ...[
            DropdownButton<int>(
              value: lead,
              isExpanded: true,
              items: [
                for (final n in [5, 10, 15, 30, 60])
                  DropdownMenuItem(
                    value: n,
                    child: Text('$n ${context.tr('minutes before start')}'),
                  ),
              ],
              onChanged: (value) => setState(() => lead = value ?? lead),
            ),
            for (final time in times)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(_date(context, time['startsAt'])),
                trailing: const Icon(Icons.add_alert_outlined),
                onTap: () async {
                  final start = DateTime.tryParse(
                    time['startsAt']?.toString() ?? '',
                  );
                  if (start == null) return;
                  final reminder = ServiceReminder(
                    id: '${widget.c.selected?.id}:$serviceId:${time['id']}:$lead',
                    title: serviceName,
                    fireAt: start.subtract(Duration(minutes: lead)),
                  );
                  try {
                    if (!await prefs.addReminder(reminder) && context.mounted) {
                      _feedbackNotice(
                        context,
                        'Reminder time has passed or notifications are unavailable.',
                      );
                    }
                  } catch (_) {
                    if (context.mounted) {
                      _feedbackNotice(context, 'Could not schedule reminder.');
                    }
                  }
                },
              ),
          ],
        ],
      ),
    );
  }
}

class _CompanionSettings extends StatelessWidget {
  const _CompanionSettings();
  @override
  Widget build(BuildContext context) {
    final prefs = context.prefs;
    return ListenableBuilder(
      listenable: prefs,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(context.tr('Live lock-screen countdown')),
            subtitle: Text(
              context.tr(
                'Share the last synchronized countdown on the lock screen. Open the app to refresh after changes.',
              ),
            ),
            value: prefs.liveActivityEnabled,
            onChanged: (value) async {
              try {
                if (!await prefs.setLiveActivity(value) && context.mounted) {
                  _feedbackNotice(
                    context,
                    'Live countdown or notifications are unavailable.',
                  );
                }
              } catch (_) {
                if (context.mounted) {
                  _feedbackNotice(context, 'Could not update live countdown.');
                }
              }
            },
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(context.tr('Watch companion')),
            subtitle: Text(
              context.tr(
                'Show countdowns on your paired watch. Open the phone app to enable watch controls.',
              ),
            ),
            value: prefs.companionEnabled,
            onChanged: prefs.setCompanionEnabled,
          ),
        ],
      ),
    );
  }
}

class _ShortcutGuide extends StatelessWidget {
  const _ShortcutGuide();
  @override
  Widget build(BuildContext context) => Column(
    children: [
      for (final (key, action) in [
        ('Space / Media play-pause', 'Start or pause'),
        ('Right arrow / Media next', 'Next item'),
        ('Left arrow / Media previous', 'Previous item'),
        ('Escape', 'Emergency hold'),
      ])
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(context.tr(action)),
          subtitle: Text(context.tr(key)),
        ),
    ],
  );
}

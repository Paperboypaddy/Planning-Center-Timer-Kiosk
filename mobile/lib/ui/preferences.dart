part of '../main.dart';

class _Unlock extends StatelessWidget {
  const _Unlock(this.settings);
  final OperatorSettings settings;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const TimerMark(size: 64),
              const SizedBox(height: 24),
              Text(
                context.tr('Service Timer is locked'),
                textAlign: TextAlign.center,
                style: _type(26, weight: FontWeight.w700),
              ),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: settings.authenticating
                    ? null
                    : () async {
                        if (!await settings.unlock() && context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                context.tr('Could not unlock. Try again.'),
                              ),
                            ),
                          );
                        }
                      },
                icon: const Icon(Icons.fingerprint_rounded),
                label: Text(context.tr('Unlock')),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

Future<void> _toggleLock(BuildContext context) async {
  final prefs = context.prefs;
  if (prefs.controlsLocked &&
      !await _confirm(
        context,
        'Unlock controls?',
        'This device will be able to change the live timer again.',
        action: 'Unlock',
      )) {
    return;
  }
  await prefs.setControlsLocked(!prefs.controlsLocked);
}

Future<void> _guide(BuildContext context, app.TimerController c) async {
  final prefs = context.prefs;
  final action = await _sheet<String>(
    context,
    'Connect your first kiosk',
    Builder(
      builder: (sheet) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const _Spotlight(),
          for (final (icon, title, detail) in [
            (
              Icons.wifi_rounded,
              'Join the kiosk network',
              'Use the same Wi-Fi as the TV. Allow local network access on your phone.',
            ),
            (
              Icons.tv_rounded,
              'Choose the TV',
              'Tap its name or enter its hostname or IP address.',
            ),
            (
              Icons.verified_user_outlined,
              'Compare five symbols',
              'Check the symbols on the TV in order before confirming. Then sign in with the kiosk account.',
            ),
          ])
            ListTile(
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 6,
                vertical: 4,
              ),
              leading: Icon(icon, color: context.accent),
              title: Text(
                context.tr(title),
                style: _type(17, weight: FontWeight.w600),
              ),
              subtitle: Text(
                context.tr(detail),
                style: _type(15, color: context.muted),
              ),
            ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: () => Navigator.pop(sheet, 'connect'),
            child: Text(context.tr('Find a kiosk')),
          ),
          if (!c.demoMode)
            TextButton(
              onPressed: () => Navigator.pop(sheet, 'demo'),
              child: Text(context.tr('Try the demo')),
            ),
        ],
      ),
    ),
  );
  if (action == null || !context.mounted) return;
  unawaited(prefs.setOnboardingSeen(true));
  if (action == 'demo') {
    context.session.toggleDemo();
  } else if (c.page == app.Page.kiosks) {
    await c.scan();
  } else {
    await c.findKiosks();
  }
}

String _quality(BuildContext context, ConnectionQuality level) =>
    context.tr(switch (level) {
      ConnectionQuality.excellent => 'Excellent',
      ConnectionQuality.good => 'Good',
      ConnectionQuality.poor => 'Slow',
      ConnectionQuality.reconnecting => 'Reconnecting…',
      ConnectionQuality.offline => 'Offline',
      ConnectionQuality.unknown => 'Checking…',
    });

Future<void> _diagnostics(
  BuildContext context,
  app.TimerController c,
) => _sheet<void>(
  context,
  'Connection details',
  ListenableBuilder(
    listenable: c,
    builder: (context, _) {
      final details = c.diagnostics;
      final sync = c.lastSynchronized?.toLocal();
      final latency = c.roundTripTime?.inMilliseconds;
      final discovery = details['discoveryAvailable'];
      final rows = <String, String>{
        if (c.demoMode) 'Connection': context.tr('Practice mode'),
        if (!c.demoMode && c.page == app.Page.timer) ...{
          'Connection': _quality(context, c.connectionQuality),
          'Response time': latency == null ? '—' : '$latency ms',
          'Last synchronized': sync == null ? '—' : _date(context, sync),
          'Missed updates': '${details['failedPolls'] ?? 0}',
          'TV display': context.tr(
            c.timer?.connected == true ? 'TV connected' : 'TV offline',
          ),
        },
        if (!c.demoMode) ...{
          'Local discovery': context.tr(
            c.scanning
                ? 'Searching nearby…'
                : discovery == false
                ? 'Unavailable'
                : discovery == true
                ? 'Available'
                : 'Idle',
          ),
          'Kiosks found': '${c.online.length}',
          'Saved pairings': '${c.saved.length}',
          'Secure storage': context.tr(
            c.storageWarning == null ? 'Available' : 'Needs attention',
          ),
        },
      };
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final row in rows.entries)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
              child: Wrap(
                alignment: WrapAlignment.spaceBetween,
                spacing: 12,
                runSpacing: 6,
                children: [
                  Text(
                    context.tr(row.key),
                    style: _type(15, color: context.muted),
                  ),
                  Text(row.value, style: _type(15, weight: FontWeight.w600)),
                ],
              ),
            ),
          if (!c.demoMode) ...[
            const SizedBox(height: 14),
            Text(
              context.tr(
                'Check Wi-Fi and local network permission. If discovery fails, enter the address manually. After a certificate change, compare the symbols again.',
              ),
              style: _type(15, color: context.muted),
            ),
            const SizedBox(height: 18),
            if (c.page != app.Page.login)
              FilledButton.icon(
                onPressed: c.busy
                    ? null
                    : c.page == app.Page.timer
                    ? c.retryConnection
                    : c.scan,
                icon: const Icon(Icons.refresh_rounded),
                label: Text(
                  context.tr(
                    c.page == app.Page.timer ? 'Sync now' : 'Search again',
                  ),
                ),
              ),
          ],
        ],
      );
    },
  ),
);

int _step(app.TimerController c) {
  final seconds = c.operatorSettings.adjustmentSeconds;
  return !c.demoMode && seconds < 60 ? 60 : seconds;
}

String _stepLabel(BuildContext context, int seconds) {
  final unit = seconds < 60 ? context.tr('sec') : context.tr('min');
  final n = seconds < 60 ? seconds : seconds ~/ 60;
  return context.strings.language == 'ko' ? '$n$unit' : '$n $unit';
}

Future<void> _preferences(BuildContext context, app.TimerController c) =>
    _sheet<void>(context, 'App preferences', _Preferences(c));

class _Preferences extends StatefulWidget {
  const _Preferences(this.c);
  final app.TimerController c;
  @override
  State<_Preferences> createState() => _PreferencesState();
}

class _PreferencesState extends State<_Preferences> {
  late final available = widget.c.operatorSettings.biometricAvailable();
  bool authFailed = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.c;
    final p = context.prefs;
    Widget section(String title) => Padding(
      padding: const EdgeInsets.fromLTRB(8, 20, 8, 8),
      child: Semantics(
        header: true,
        child: Text(
          context.tr(title),
          style: _type(17, color: context.accent, weight: FontWeight.w700),
        ),
      ),
    );
    Widget toggle(
      String title,
      bool value,
      ValueChanged<bool>? change, [
      String? detail,
    ]) => SwitchListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 8),
      title: Text(context.tr(title), style: _type(16, weight: FontWeight.w600)),
      subtitle: detail == null
          ? null
          : Text(context.tr(detail), style: _type(14, color: context.muted)),
      value: value,
      onChanged: change,
    );
    Widget options<T>(
      Map<T, String> values,
      T current,
      ValueChanged<T> select,
    ) => Wrap(
      spacing: 8,
      runSpacing: 2,
      children: [
        for (final opt in values.entries)
          ChoiceChip(
            label: Text(context.tr(opt.value)),
            selected: opt.key == current,
            onSelected: (_) => select(opt.key),
          ),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (c.diagnostics['settingsError'] == true ||
            c.diagnostics['widgetError'] == true)
          Text(
            context.tr(
              'Could not save preferences or refresh the widget. Try again.',
            ),
            style: _type(15, color: context.amber),
          ),
        _Option(
          title: context.tr('Connection details'),
          icon: Icons.network_check_rounded,
          onTap: () => _diagnostics(context, c),
        ),
        _Option(
          title: context.tr('Production tools'),
          icon: Icons.dashboard_outlined,
          onTap: () => _productionHub(context, c),
        ),
        if (!c.demoMode) ...[section('Account'), _Account(c)],
        section('Timer controls'),
        toggle(
          'Observer mode',
          p.observerMode,
          p.setObserverMode,
          'Hide timer controls on this device. Anyone using this phone can turn them back on.',
        ),
        toggle(
          'Haptic feedback',
          p.haptics,
          p.setHaptics,
          'Feel confirmed actions, low time and overtime.',
        ),
        section('Time adjustment'),
        options<int>(
          {
            for (final n in [
              if (c.demoMode) ...[15, 30],
              60,
              120,
              300,
            ])
              n: _stepLabel(context, n),
          },
          _step(c),
          p.setAdjustmentSeconds,
        ),
        Text(
          context.tr(
            c.demoMode
                ? 'Sub-minute steps are available in the demo only.'
                : 'The kiosk applies longer adjustments in one-minute steps.',
          ),
          style: _type(14, color: context.muted),
        ),
        section('Appearance'),
        options<OperatorTheme>(
          {
            OperatorTheme.system: 'System',
            OperatorTheme.light: 'Light',
            OperatorTheme.dark: 'Dark',
            OperatorTheme.amoled: 'AMOLED',
          },
          p.theme,
          p.setTheme,
        ),
        section('Language'),
        options<String?>(
          {null: 'System', 'en': 'English', 'es': 'Español', 'ko': '한국어'},
          p.locale,
          p.setLocale,
        ),
        section('Accessibility'),
        toggle(
          'Reduce motion',
          p.reducedMotion,
          p.setReducedMotion,
          'Minimize transitions and animated controls.',
        ),
        toggle(
          'Colorblind-friendly colors',
          p.colorblind,
          p.setColorblind,
          'Use blue, amber and magenta alongside status labels and icons.',
        ),
        section('Privacy'),
        FutureBuilder<bool>(
          future: available,
          builder: (context, snapshot) {
            final supported = snapshot.data == true || p.biometricEnabled;
            return toggle(
              'Biometric app lock',
              p.biometricEnabled,
              !supported || p.authenticating
                  ? null
                  : (enabled) async {
                      final ok = await p.setBiometricEnabled(enabled);
                      if (mounted) setState(() => authFailed = !ok);
                    },
              supported
                  ? 'Unlock after leaving the app with biometrics or device credentials.'
                  : 'Set up biometrics on a supported device to use app lock.',
            );
          },
        ),
        if (authFailed)
          Text(
            context.tr('Verification failed. Try again.'),
            style: _type(14, color: context.amber),
          ),
        toggle(
          'Home screen widget',
          p.widgetEnabled,
          p.setWidgetEnabled,
          'Show the timer and next item outside the app. Add Service Timer from your home screen widget picker.',
        ),
        if (p.widgetEnabled)
          Padding(
            padding: const EdgeInsets.all(8),
            child: Text(
              context.tr(
                'The widget counts from the last sync. Reopen the app to refresh. Locking the app hides the timer. Demo services stay private.',
              ),
              style: _type(14, color: context.muted),
            ),
          ),
        if (c.page == app.Page.kiosks && !c.demoMode)
          _Option(
            title: context.tr('Connection guide'),
            icon: Icons.help_outline_rounded,
            onTap: () {
              unawaited(_guide(context, c));
            },
          ),
      ],
    );
  }
}

/// Who uses this app, and the way to change it.
class _Account extends StatelessWidget {
  const _Account(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: c,
    builder: (context, _) {
      final person = c.person;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: 8),
            leading: Icon(
              person == null
                  ? Icons.phonelink_lock_rounded
                  : Icons.person_outline_rounded,
              color: context.accent,
            ),
            title: Text(
              person?.name ?? context.tr('Local only'),
              style: _type(16, weight: FontWeight.w600),
            ),
            subtitle: Text(
              person == null
                  ? context.tr(
                      'Each kiosk asks for its own username and password.',
                    )
                  : person.organizationName ??
                        context.tr('Signed in with Planning Center'),
              style: _type(14, color: context.muted),
            ),
          ),
          if (c.message != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: Semantics(
                liveRegion: true,
                child: Text(
                  context.tr(c.message!),
                  style: _type(14, color: context.amber),
                ),
              ),
            ),
          if (person == null)
            _Option(
              title: context.tr('Sign in with Planning Center'),
              icon: Icons.login_rounded,
              onTap: c.busy ? null : c.signInToApp,
            )
          else
            _Option(
              title: context.tr('Sign out and use local only'),
              icon: Icons.logout_rounded,
              onTap: c.busy
                  ? null
                  : () async {
                      if (await _confirm(
                        context,
                        'Sign out of Planning Center?',
                        'Kiosks that you opened with this account will ask you to sign in again.',
                        action: 'Sign out',
                      )) {
                        await c.continueLocal();
                      }
                    },
            ),
        ],
      );
    },
  );
}

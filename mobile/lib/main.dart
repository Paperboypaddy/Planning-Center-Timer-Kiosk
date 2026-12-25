import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'src/demo.dart';
import 'src/operator.dart';
import 'src/production.dart';

import 'src/api.dart';
import 'src/controller.dart' as app;
import 'src/models.dart';
import 'src/platform.dart';

part 'ui/design.dart';
part 'ui/connect.dart';
part 'ui/console.dart';
part 'ui/sheets.dart';
part 'ui/preferences.dart';
part 'ui/localization.dart';
part 'ui/network.dart';
part 'ui/plans.dart';
part 'ui/production.dart';

void main() => runApp(
  ServiceTimerApp(
    controller: app.TimerController(HttpsKioskApi(), NativeDevicePlatform()),
  ),
);

class ServiceTimerApp extends StatefulWidget {
  const ServiceTimerApp({super.key, required this.controller});
  final app.TimerController controller;

  @override
  State<ServiceTimerApp> createState() => _ServiceTimerAppState();
}

class _ServiceTimerAppState extends State<ServiceTimerApp>
    with WidgetsBindingObserver {
  app.TimerController? _demo;
  app.TimerController get controller => _demo ?? widget.controller;
  OperatorSettings get settings => widget.controller.operatorSettings;
  final _navigator = GlobalKey<NavigatorState>();
  late app.Page _page;
  bool _focused = false;

  void _dismissStaleRoutes() {
    if (controller.page == _page) return;
    _page = controller.page;
    if (_focused) _setFocus(false);
    _navigator.currentState?.popUntil((route) => route.isFirst);
  }

  /// A scanned kiosk that still needs Planning Center goes straight to the
  /// real sign-in, then to choosing a service. This runs once for each scan.
  void _signInAfterScan() {
    final c = controller;
    if (!c.takePcoSignIn()) return;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted || c != controller || !await c.connectPlanningCenter()) {
        return;
      }
      // Unlocking the app rebuilds the navigator, so look it up afterwards.
      await WidgetsBinding.instance.endOfFrame;
      final context = _navigator.currentContext;
      if (context != null && context.mounted && c == controller) {
        await _services(context, c);
      }
    });
  }

  void _setFocus(bool value) => setState(() => _focused = value);

  void _toggleDemo() => _swapPractice();

  void _swapPractice([PlanPreview? plan]) {
    if (controller.busy || settings.locked) return;
    _navigator.currentState?.popUntil((route) => route.isFirst);
    controller.removeListener(_dismissStaleRoutes);
    if (_demo == null) {
      unawaited(widget.controller.lifecycle(false));
      _demo = createDemoController(settings: settings, plan: plan);
      unawaited(controller.initialize());
    } else {
      _demo!.dispose();
      _demo = null;
      unawaited(controller.lifecycle(true));
    }
    _page = controller.page;
    controller.addListener(_dismissStaleRoutes);
    _setFocus(false);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _page = controller.page;
    controller.addListener(_dismissStaleRoutes);
    // Practice kiosks never sign in, so only the real controller matters.
    widget.controller.addListener(_signInAfterScan);
    settings.productionPlatform.setCommandHandler(
      (data) => controller.companionCommand(data),
    );
    unawaited(controller.initialize());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused &&
        settings.biometricEnabled &&
        !settings.authenticating &&
        !settings.locked) {
      _navigator.currentState?.popUntil((route) => route.isFirst);
      settings.lock();
    }
    unawaited(controller.lifecycle(state == AppLifecycleState.resumed));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    settings.productionPlatform.setCommandHandler(null);
    controller.removeListener(_dismissStaleRoutes);
    widget.controller.removeListener(_signInAfterScan);
    _demo?.dispose();
    widget.controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: settings,
    builder: (context, _) {
      final mode = switch (settings.theme) {
        OperatorTheme.system => ThemeMode.system,
        OperatorTheme.light => ThemeMode.light,
        _ => ThemeMode.dark,
      };
      return _Session(
        settings: settings,
        controller: controller,
        startRehearsal: (plan) => _swapPractice(plan),
        toggleDemo: _toggleDemo,
        setFocus: _setFocus,
        focused: _focused,
        child: MaterialApp(
          title: 'Service Timer',
          debugShowCheckedModeBanner: false,
          navigatorKey: _navigator,
          locale: settings.locale == null ? null : Locale(settings.locale!),
          supportedLocales: const [
            Locale('en'),
            Locale('ko'),
            Locale('en', 'GB'),
            Locale('en', 'US'),
            Locale('en', 'AU'),
            Locale('en', 'CA'),
          ],
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          themeMode: mode,
          theme: _theme(settings, Brightness.light),
          darkTheme: _theme(settings, Brightness.dark),
          themeAnimationDuration: settings.reducedMotion
              ? Duration.zero
              : kThemeAnimationDuration,
          builder: (context, child) {
            final media = MediaQuery.of(context);
            return MediaQuery(
              data: media.copyWith(
                disableAnimations:
                    settings.reducedMotion || media.disableAnimations,
              ),
              child: !settings.loaded
                  ? const Scaffold(
                      body: Center(child: CircularProgressIndicator()),
                    )
                  : settings.locked
                  ? _Unlock(settings)
                  : child!,
            );
          },
          home: ListenableBuilder(
            listenable: controller,
            builder: (context, _) => Focus(
              autofocus: true,
              onKeyEvent: (node, event) =>
                  _handleProductionShortcut(context, controller, event),
              child: _Home(controller, key: ObjectKey(controller)),
            ),
          ),
        ),
      );
    },
  );
}

class _Session extends InheritedWidget {
  const _Session({
    required this.settings,
    required this.controller,
    required this.startRehearsal,
    required this.toggleDemo,
    required this.setFocus,
    required this.focused,
    required super.child,
  });

  final OperatorSettings settings;
  final app.TimerController controller;
  final ValueChanged<PlanPreview> startRehearsal;
  final VoidCallback toggleDemo;
  final ValueChanged<bool> setFocus;
  final bool focused;

  @override
  bool updateShouldNotify(_Session oldWidget) => true;
}

extension _SessionAccess on BuildContext {
  _Session get session => dependOnInheritedWidgetOfExactType<_Session>()!;
  OperatorSettings get prefs => session.settings;
  bool get restricted =>
      prefs.observerMode ||
      prefs.controlsLocked ||
      !session.controller.canOperate ||
      session.controller.timer?.held == true;
}

KeyEventResult _handleProductionShortcut(
  BuildContext context,
  app.TimerController c,
  KeyEvent event,
) {
  if (event is! KeyDownEvent ||
      ModalRoute.of(context)?.isCurrent == false ||
      !c.canSendProductionCommand ||
      c.timer == null) {
    return KeyEventResult.ignored;
  }
  final focus = FocusManager.instance.primaryFocus?.context;
  if (focus?.widget is EditableText ||
      focus?.findAncestorWidgetOfExactType<EditableText>() != null) {
    return KeyEventResult.ignored;
  }
  final timer = c.timer!, key = event.logicalKey;
  if (key == LogicalKeyboardKey.escape && c.supportsProduction && !timer.held) {
    unawaited(c.command('hold'));
    return KeyEventResult.handled;
  }
  if (timer.held) return KeyEventResult.ignored;
  if ([
    LogicalKeyboardKey.space,
    LogicalKeyboardKey.mediaPlayPause,
    LogicalKeyboardKey.gameButtonA,
  ].contains(key)) {
    unawaited(c.command(timer.running ? 'pause' : 'start'));
  } else if ([
        LogicalKeyboardKey.arrowRight,
        LogicalKeyboardKey.mediaTrackNext,
        LogicalKeyboardKey.gameButtonRight1,
      ].contains(key) &&
      timer.index + 1 < timer.items.length) {
    unawaited(c.command('jump', {'index': timer.index + 1}));
  } else if ([
        LogicalKeyboardKey.arrowLeft,
        LogicalKeyboardKey.mediaTrackPrevious,
        LogicalKeyboardKey.gameButtonLeft1,
      ].contains(key) &&
      timer.index > 0) {
    unawaited(c.command('jump', {'index': timer.index - 1}));
  } else {
    return KeyEventResult.ignored;
  }
  return KeyEventResult.handled;
}

class _Home extends StatelessWidget {
  const _Home(this.c, {super.key});
  final app.TimerController c;

  @override
  Widget build(BuildContext context) {
    final timer = c.page == app.Page.timer;
    final kiosks = c.page == app.Page.kiosks || c.page == app.Page.welcome;
    final size = MediaQuery.sizeOf(context);
    final mountedPhone = size.width > size.height && size.height < 540;
    final hasPlan = timer && c.timer?.items.isNotEmpty == true;
    final focused = hasPlan && context.session.focused;
    final wide =
        hasPlan &&
        !focused &&
        !mountedPhone &&
        size.width >= 800 &&
        MediaQuery.textScalerOf(context).scale(16) <= 21;
    final desk = hasPlan && mountedPhone && size.width >= 530;
    return PopScope(
      canPop: kiosks && !c.busy && !c.demoMode,
      onPopInvokedWithResult: (popped, _) {
        if (popped || c.busy) return;
        if (focused) {
          context.session.setFocus(false);
        } else if (c.demoMode) {
          context.session.toggleDemo();
        } else if (!kiosks) {
          unawaited(c.findKiosks());
        }
      },
      child: Scaffold(
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: wide || desk || focused ? 1152 : 580,
              ),
              child: Column(
                children: [
                  _Header(c),
                  SizedBox(
                    height: 2,
                    child: c.busy
                        ? LinearProgressIndicator(
                            semanticsLabel: context.tr('Connecting to kiosk'),
                          )
                        : null,
                  ),
                  if (desk || focused)
                    Expanded(
                      child: _Stage(c, landscape: desk, focused: focused),
                    )
                  else
                    Expanded(
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            flex: 11,
                            child: SingleChildScrollView(
                              // A new step or problem starts at the top.
                              key: ValueKey((
                                c.page,
                                c.networkStep,
                                (c.page == app.Page.nearby ||
                                        c.page == app.Page.network) &&
                                    c.message != null,
                              )),
                              keyboardDismissBehavior:
                                  ScrollViewKeyboardDismissBehavior.onDrag,
                              padding: const EdgeInsets.fromLTRB(
                                20,
                                12,
                                20,
                                32,
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  if (c.storageWarning != null)
                                    _Notice(c, storage: true),
                                  if (c.message != null) _Notice(c),
                                  switch (c.page) {
                                    app.Page.welcome => _Welcome(c),
                                    app.Page.kiosks => _Discovery(c),
                                    app.Page.nearby => _Nearby(c),
                                    app.Page.network => _Network(c),
                                    app.Page.login => _Login(
                                      c,
                                      key: ValueKey(c.selected?.id),
                                    ),
                                    app.Page.timer => _Console(c, wide: wide),
                                  },
                                ],
                              ),
                            ),
                          ),
                          if (wide &&
                              !context.prefs.hiddenPanels.contains(
                                ControlPanel.order,
                              ) &&
                              c.timer?.items.isNotEmpty == true)
                            Expanded(
                              flex: 10,
                              child: SingleChildScrollView(
                                padding: const EdgeInsets.fromLTRB(
                                  20,
                                  12,
                                  20,
                                  32,
                                ),
                                child: _Order(c, c.timer!),
                              ),
                            ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) {
    final timer = c.page == app.Page.timer;
    final connected = c.timer?.connected == true && !c.reconnecting;
    final focused =
        context.session.focused && c.timer?.items.isNotEmpty == true;
    final signal = _quality(context, c.connectionQuality);
    final label = c.demoMode
        ? context.tr('Practice mode')
        : c.demoKiosk
        ? context.tr('TV demo · Sample data')
        : c.reconnecting
        ? context.tr('Reconnecting…')
        : [
            context.tr(connected ? 'TV connected' : 'TV offline'),
            if (c.overBluetooth)
              context.tr('Bluetooth')
            else if (c.roundTripTime != null)
              signal,
          ].join(' · ');
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
      child: Row(
        children: [
          if (c.demoMode)
            IconButton(
              tooltip: context.tr('Exit demo'),
              icon: const Icon(Icons.close_rounded),
              onPressed: c.busy ? null : context.session.toggleDemo,
            )
          else if (c.page == app.Page.kiosks || c.page == app.Page.welcome)
            const Padding(
              padding: EdgeInsets.fromLTRB(8, 10, 10, 10),
              child: TimerMark(size: 32),
            )
          else
            IconButton(
              tooltip: context.tr('Switch kiosk'),
              onPressed: c.busy ? null : c.findKiosks,
              icon: const Icon(Icons.arrow_back_rounded),
            ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  c.demoMode
                      ? context.tr(
                          c.rehearsalMode
                              ? 'Imported rehearsal'
                              : 'Demo service',
                        )
                      : _shortName(
                          c.selected == null
                              ? 'Service Timer'
                              : context.prefs.kioskName(
                                  c.selected!.id,
                                  c.selected!.name,
                                ),
                        ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: _type(
                    timer ? 17 : 19,
                    weight: FontWeight.w700,
                    spacing: -.45,
                  ),
                ),
                if (timer)
                  Row(
                    children: [
                      _Dot(connected ? context.mint : context.amber),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: _type(
                            13,
                            color: connected ? context.muted : context.amber,
                          ),
                        ),
                      ),
                    ],
                  ),
              ],
            ),
          ),
          if (timer && c.timer?.items.isNotEmpty == true) ...[
            if (!context.prefs.observerMode)
              IconButton(
                tooltip: context.tr(
                  context.prefs.controlsLocked
                      ? 'Unlock controls'
                      : 'Lock controls',
                ),
                onPressed: c.busy ? null : () => _toggleLock(context),
                icon: Icon(
                  context.prefs.controlsLocked
                      ? Icons.lock_rounded
                      : Icons.lock_open_rounded,
                  color: context.prefs.controlsLocked
                      ? context.amber
                      : context.muted,
                ),
              ),
            IconButton(
              tooltip: context.tr(focused ? 'Exit focus mode' : 'Focus mode'),
              onPressed: () => context.session.setFocus(!focused),
              icon: Icon(
                focused
                    ? Icons.fullscreen_exit_rounded
                    : Icons.fullscreen_rounded,
              ),
            ),
          ],
          if (!focused && c.page != app.Page.welcome)
            IconButton(
              tooltip: context.tr(timer ? 'Settings' : 'App preferences'),
              onPressed: c.busy
                  ? null
                  : () => timer
                        ? _settings(context, c)
                        : _preferences(context, c),
              icon: const Icon(Icons.settings_outlined),
            ),
        ],
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice(this.c, {this.storage = false});
  final app.TimerController c;
  final bool storage;
  @override
  Widget build(BuildContext context) {
    final text = storage ? c.storageWarning! : c.message!;
    final positive = text == 'TV verified.';
    final tone = positive ? context.mint : context.amber;
    return Semantics(
      liveRegion: true,
      child: Container(
        margin: const EdgeInsets.only(bottom: 16),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          color: tone.withValues(alpha: .1),
        ),
        child: Column(
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  positive
                      ? Icons.verified_outlined
                      : Icons.info_outline_rounded,
                  color: tone,
                  size: 21,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(context.tr(text), style: _type(15, color: tone)),
                ),
              ],
            ),
            if (storage && c.needsStorageRecovery)
              TextButton(
                onPressed: c.busy
                    ? null
                    : () async {
                        if (await _confirm(
                          context,
                          'Recover saved kiosks?',
                          'Keep readable pairings and replace damaged records. The previous encrypted data will be retained when available. You may need to pair again.',
                          action: 'Recover',
                        )) {
                          await c.recoverStorage();
                        }
                      },
                child: Text(context.tr('Recover saved kiosks')),
              ),
          ],
        ),
      ),
    );
  }
}

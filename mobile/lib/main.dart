import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'src/api.dart';
import 'src/controller.dart' as app;
import 'src/models.dart';
import 'src/platform.dart';

part 'ui/design.dart';
part 'ui/connect.dart';
part 'ui/console.dart';
part 'ui/sheets.dart';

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
  app.TimerController get controller => widget.controller;
  final _navigator = GlobalKey<NavigatorState>();
  late app.Page _page;

  // A session may expire while a plan or settings panel is still open.
  void _dismissStaleRoutes() {
    if (controller.page == _page) return;
    _page = controller.page;
    _navigator.currentState?.popUntil((route) => route.isFirst);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _page = controller.page;
    controller.addListener(_dismissStaleRoutes);
    unawaited(controller.initialize());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    unawaited(controller.lifecycle(state == AppLifecycleState.resumed));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    controller.removeListener(_dismissStaleRoutes);
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Service Timer',
    debugShowCheckedModeBanner: false,
    navigatorKey: _navigator,
    theme: _theme(),
    home: ListenableBuilder(
      listenable: controller,
      builder: (context, _) => _Home(controller),
    ),
  );
}

class _Home extends StatelessWidget {
  const _Home(this.c);
  final app.TimerController c;

  @override
  Widget build(BuildContext context) {
    final timer = c.page == app.Page.timer;
    final kiosks = c.page == app.Page.kiosks;
    final wide =
        timer &&
        MediaQuery.sizeOf(context).width >= 800 &&
        MediaQuery.textScalerOf(context).scale(16) <= 21;
    return PopScope(
      canPop: kiosks && !c.busy,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && !c.busy && !kiosks) unawaited(c.findKiosks());
      },
      child: Scaffold(
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxWidth: wide ? 1152 : 580),
              child: Column(
                children: [
                  _Header(c),
                  SizedBox(
                    height: 2,
                    child: c.busy
                        ? const LinearProgressIndicator(
                            semanticsLabel: 'Connecting to kiosk',
                          )
                        : null,
                  ),
                  Expanded(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          flex: 11,
                          child: SingleChildScrollView(
                            key: ValueKey(c.page),
                            keyboardDismissBehavior:
                                ScrollViewKeyboardDismissBehavior.onDrag,
                            padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                if (c.storageWarning != null)
                                  _Notice(c, storage: true),
                                if (c.message != null) _Notice(c),
                                switch (c.page) {
                                  app.Page.kiosks => _Discovery(c),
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
                        if (wide && c.timer?.items.isNotEmpty == true)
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
    final connected = c.timer?.connected == true;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
      child: Row(
        children: [
          if (c.page == app.Page.kiosks)
            const Padding(
              padding: EdgeInsets.fromLTRB(8, 10, 10, 10),
              child: TimerMark(size: 32),
            )
          else
            IconButton(
              tooltip: 'Switch kiosk',
              onPressed: c.busy ? null : c.findKiosks,
              icon: const Icon(Icons.arrow_back_rounded),
            ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _shortName(c.selected?.name ?? 'Service Timer'),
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
                      _Dot(connected ? _mint : _amber),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          connected ? 'TV connected' : 'TV offline',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: _type(13, color: connected ? _muted : _amber),
                        ),
                      ),
                    ],
                  ),
              ],
            ),
          ),
          if (timer)
            IconButton(
              tooltip: 'Settings',
              onPressed: c.busy ? null : () => _settings(context, c),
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
    final tone = positive ? _mint : _amber;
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
                  child: Text(text, style: _type(15, color: tone)),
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
                child: const Text('Recover saved kiosks'),
              ),
          ],
        ),
      ),
    );
  }
}

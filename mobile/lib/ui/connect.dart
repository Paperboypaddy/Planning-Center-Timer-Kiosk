part of '../main.dart';

/// Asked once, before the app looks for kiosks.
class _Welcome extends StatelessWidget {
  const _Welcome(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const _Spotlight(),
      const SizedBox(height: 16),
      _Heading(
        context.tr('Welcome to Service Timer'),
        detail: context.tr('Choose how you sign in to your kiosks.'),
      ),
      const SizedBox(height: 28),
      FilledButton.icon(
        onPressed: c.busy ? null : c.signInToApp,
        icon: const Icon(Icons.login_rounded),
        label: Text(context.tr('Sign in with Planning Center')),
      ),
      const SizedBox(height: 8),
      Text(
        context.tr(
          'Control the kiosks that belong to your church with your own account.',
        ),
        style: _type(14, color: context.muted),
      ),
      const SizedBox(height: 24),
      OutlinedButton(
        onPressed: c.busy ? null : c.continueLocal,
        child: Text(context.tr('Continue local only')),
      ),
      const SizedBox(height: 8),
      Text(
        context.tr(
          'You need the username and password of each kiosk that you control.',
        ),
        style: _type(14, color: context.muted),
      ),
      const SizedBox(height: 24),
      Text(
        context.tr('You can change this later in the app preferences.'),
        style: _type(14, color: context.muted),
      ),
      TextButton.icon(
        onPressed: c.busy ? null : context.session.toggleDemo,
        icon: const Icon(Icons.play_circle_outline_rounded),
        label: Text(context.tr('Try the demo')),
      ),
    ],
  );
}

class _Discovery extends StatelessWidget {
  const _Discovery(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) {
    final count = c.online.length;
    final newDevices = c.online.values.where((k) => !c.saved.containsKey(k.id));
    final empty = count == 0 && c.saved.isEmpty;
    final savedKiosks = c.saved.values.toList();
    final favorites = context.prefs.favoriteIds;
    savedKiosks.sort((a, b) {
      if (favorites.contains(a.id) == favorites.contains(b.id)) {
        return context.prefs
                    .kioskGroup(a.id)
                    .compareTo(context.prefs.kioskGroup(b.id)) !=
                0
            ? context.prefs
                  .kioskGroup(a.id)
                  .compareTo(context.prefs.kioskGroup(b.id))
            : context.prefs
                  .kioskName(a.id, a.name)
                  .compareTo(context.prefs.kioskName(b.id, b.name));
      }
      return favorites.contains(a.id) ? -1 : 1;
    });
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (empty || MediaQuery.sizeOf(context).height >= 680)
          const _Spotlight(),
        const SizedBox(height: 16),
        _Heading(
          context.tr('Choose a kiosk'),
          detail: context.tr(
            c.demoMode
                ? 'Select the practice kiosk to compare symbols with a simulated TV.'
                : 'Connect to the same Wi-Fi or local network as the TV.',
          ),
        ),
        if (!c.demoMode && !context.prefs.onboardingSeen && savedKiosks.isEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 14),
            child: _Option(
              title: context.tr('Connection guide'),
              icon: Icons.help_outline_rounded,
              onTap: c.busy ? null : () => _guide(context, c),
            ),
          ),
        const SizedBox(height: 14),
        Row(
          children: [
            Icon(
              c.scanning ? Icons.wifi_find_rounded : Icons.wifi_rounded,
              size: 21,
              color: context.accent,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                count > 0
                    ? count == 1
                          ? context.tr('1 kiosk online')
                          : context.phrase('{count} kiosks online', {
                              'count': count,
                            })
                    : c.scanning
                    ? context.tr('Searching nearby…')
                    : context.tr('No kiosks online'),
                style: _type(
                  15,
                  color: context.accent,
                  weight: FontWeight.w600,
                ),
              ),
            ),
            IconButton(
              tooltip: context.tr('Search again'),
              onPressed: c.busy ? null : c.scan,
              icon: const Icon(Icons.refresh_rounded),
            ),
          ],
        ),
        if (empty && !c.demoMode) ...[
          Divider(height: 1, color: context.line),
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(
              c.scanning
                  ? context.tr(
                      'Your kiosks will appear here. You can also connect by hostname or IP address.',
                    )
                  : context.tr(
                      'Make sure the kiosk is running and local network access is allowed. You can also enter its address below.',
                    ),
              style: _type(15, color: context.muted, height: 1.45),
            ),
          ),
        ],
        if (!c.demoMode && savedKiosks.isNotEmpty)
          _Option(
            title: context.tr('Multi-kiosk dashboard'),
            icon: Icons.dashboard_outlined,
            onTap: c.busy ? null : () => _dashboard(context, c),
          ),
        for (final saved in savedKiosks)
          _KioskRow(c, c.online[saved.id], saved),
        for (final kiosk in newDevices) _KioskRow(c, kiosk, null),
        if (!empty) const SizedBox(height: 10),
        if (!c.demoMode)
          OutlinedButton.icon(
            onPressed: c.busy
                ? null
                : () async {
                    final address = await _sheet<String>(
                      context,
                      'Enter an address',
                      const _Address(),
                    );
                    if (address != null &&
                        context.mounted &&
                        c.page == app.Page.kiosks) {
                      c.manualAddress(address);
                    }
                  },
            icon: const Icon(Icons.add_rounded),
            label: Text(context.tr('Enter an address')),
          ),
        if (!c.demoMode) ...[
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: c.busy ? null : () => _scanPairingQr(context, c),
            icon: const Icon(Icons.qr_code_scanner),
            label: Text(context.tr('Scan kiosk QR')),
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: c.busy ? null : c.findNearby,
            icon: const Icon(Icons.bluetooth_searching_rounded),
            label: Text(context.tr('Set up a kiosk without a screen')),
          ),
          const SizedBox(height: 8),
          TextButton.icon(
            onPressed: c.busy ? null : context.session.toggleDemo,
            icon: const Icon(Icons.play_circle_outline_rounded),
            label: Text(context.tr('Try the demo')),
          ),
          Text(
            context.tr('No account or TV required. Or scan a TV in demo mode.'),
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      ],
    );
  }
}

class _KioskRow extends StatelessWidget {
  const _KioskRow(this.c, this.device, this.saved);
  final app.TimerController c;
  final Kiosk? device;
  final SavedKiosk? saved;
  @override
  Widget build(BuildContext context) {
    final kiosk = device;
    final paired = saved;
    final favorite = context.prefs.favoriteIds.contains(paired?.id);
    final name = _shortName(
      paired == null
          ? kiosk!.name
          : context.prefs.kioskName(paired.id, paired.name),
    );
    final host = kiosk?.address.authority;
    final rescue = kiosk == null && !c.scanning && !c.demoMode;
    final status = rescue
        ? context.tr('Offline · Tap for help')
        : kiosk == null
        ? context.tr('Offline')
        : paired == null
        ? context.tr('Tap to pair')
        : context.tr('Paired');
    final color = kiosk == null
        ? context.muted
        : paired == null
        ? context.accent
        : context.mint;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: context.panel,
        borderRadius: BorderRadius.circular(20),
        clipBehavior: Clip.antiAlias,
        child: Row(
          children: [
            Expanded(
              child: InkWell(
                onTap: c.busy || kiosk == null && !rescue
                    ? null
                    : kiosk == null
                    ? () => _reconnect(context, c)
                    : () => paired == null
                          ? _pair(context, c, kiosk)
                          : c.select(kiosk),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 18, 8, 18),
                  child: Row(
                    children: [
                      Icon(
                        favorite ? Icons.star_rounded : Icons.tv_rounded,
                        size: 28,
                        color: favorite ? context.amber : color,
                        semanticLabel: favorite
                            ? context.tr('Favorite kiosk')
                            : null,
                      ),
                      const SizedBox(width: 14),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              name,
                              style: _type(
                                18,
                                weight: FontWeight.w600,
                                spacing: -.3,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              host == null || name == host
                                  ? status
                                  : '$status · $host',
                              style: _type(14, color: color),
                            ),
                          ],
                        ),
                      ),
                      if (paired == null || rescue)
                        Icon(Icons.chevron_right_rounded, color: context.muted),
                    ],
                  ),
                ),
              ),
            ),
            if (paired != null && !c.demoMode)
              PopupMenuButton<String>(
                tooltip: context.tr('Kiosk options'),
                enabled: !c.busy,
                icon: const Icon(Icons.more_horiz_rounded),
                color: context.layer,
                onSelected: (action) async {
                  final prefs = context.prefs;
                  if (action == 'label') {
                    await _editKioskLabel(context, paired);
                    return;
                  }
                  if (action == 'favorite') {
                    await context.prefs.toggleFavorite(paired.id);
                    return;
                  }
                  if (action == 'identify' && kiosk != null) {
                    await _pair(context, c, kiosk, identify: true);
                  }
                  if (action == 'forget' &&
                      context.mounted &&
                      await _confirm(
                        context,
                        context.phrase('Forget {name}?', {'name': name}),
                        'Remove this pairing and its session from this phone.',
                        action: 'Forget',
                        destructive: true,
                      )) {
                    await c.forget(paired.id);
                    if (prefs.favoriteIds.contains(paired.id)) {
                      await prefs.toggleFavorite(paired.id);
                    }
                  }
                },
                itemBuilder: (_) => [
                  PopupMenuItem(
                    value: 'label',
                    child: Text(context.tr('Kiosk name and group')),
                  ),
                  PopupMenuItem(
                    value: 'favorite',
                    child: Text(
                      context.tr(
                        favorite ? 'Remove favorite' : 'Add to favorites',
                      ),
                    ),
                  ),
                  if (kiosk != null && !context.restricted)
                    PopupMenuItem(
                      value: 'identify',
                      child: Text(context.tr('Identify TV')),
                    ),
                  PopupMenuItem(
                    value: 'forget',
                    child: Text(
                      context.tr('Forget kiosk'),
                      style: TextStyle(color: context.rose),
                    ),
                  ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

class _Address extends StatefulWidget {
  const _Address();
  @override
  State<_Address> createState() => _AddressState();
}

class _AddressState extends State<_Address> {
  final field = TextEditingController();
  String? error;
  @override
  void dispose() {
    field.dispose();
    super.dispose();
  }

  void submit() {
    try {
      kioskAddress(field.text);
    } on FormatException {
      setState(
        () => error = context.tr(
          'Enter a hostname or IP address, with an optional port.',
        ),
      );
      return;
    }
    Navigator.pop(context, field.text);
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        autofocus: true,
        autocorrect: false,
        enableSuggestions: false,
        controller: field,
        keyboardType: TextInputType.url,
        textInputAction: TextInputAction.go,
        onSubmitted: (_) => submit(),
        decoration: InputDecoration(
          fillColor: context.ink,
          labelText: context.tr('Hostname or IP'),
          hintText: 'kiosk.local',
          helperText: context.tr(
            'For example, 192.168.1.50 or kiosk.local:8443',
          ),
          errorText: error,
        ),
      ),
      const SizedBox(height: 20),
      FilledButton(onPressed: submit, child: Text(context.tr('Connect'))),
    ],
  );
}

Future<void> _pair(
  BuildContext context,
  app.TimerController c,
  Kiosk kiosk, {
  bool identify = false,
  bool scanned = false,
}) async {
  final prompt = await c.beginPair(kiosk);
  if (prompt == null) return;
  final matched =
      context.mounted &&
      await showDialog<bool>(
            context: context,
            animationStyle: MediaQuery.disableAnimationsOf(context)
                ? AnimationStyle.noAnimation
                : null,
            barrierDismissible: false,
            builder: (_) => _Match(prompt, demo: c.demoMode),
          ) ==
          true;
  await c.finishPair(
    prompt,
    matched && prompt.seconds > 0,
    identifyOnly: identify,
    scanned: scanned,
  );
}

class _Match extends StatefulWidget {
  const _Match(this.prompt, {required this.demo});
  final bool demo;
  final app.PairPrompt prompt;
  @override
  State<_Match> createState() => _MatchState();
}

class _MatchState extends State<_Match> {
  late final Timer ticker;
  @override
  void initState() {
    super.initState();
    ticker = Timer.periodic(const Duration(milliseconds: 250), (_) {
      if (widget.prompt.seconds <= 0) {
        ticker.cancel();
        if (ModalRoute.of(context)?.isCurrent == true) {
          Navigator.pop(context, false);
        }
      } else {
        setState(() {});
      }
    });
  }

  @override
  void dispose() {
    ticker.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final prompt = widget.prompt;
    return Dialog(
      insetPadding: const EdgeInsets.all(16),
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _Heading(
              context.tr('Match the TV'),
              detail: context.tr(
                widget.demo
                    ? 'Compare the practice TV with your phone. Confirm only if all five symbols match in order.'
                    : 'Check the bottom-right corner of the TV. Continue only if all five symbols match in order.',
              ),
            ),
            const SizedBox(height: 22),
            if (widget.demo) ...[
              Text(
                context.tr('Practice TV'),
                style: _type(14, color: context.muted),
              ),
              const SizedBox(height: 8),
              Container(
                decoration: BoxDecoration(
                  border: Border.all(color: context.accent, width: 2),
                  borderRadius: BorderRadius.circular(12),
                ),
                padding: const EdgeInsets.all(12),
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    prompt.symbols,
                    style: const TextStyle(fontSize: 32),
                  ),
                ),
              ),
              const SizedBox(height: 20),
              Text(
                context.tr('This phone'),
                style: _type(14, color: context.muted),
              ),
              const SizedBox(height: 8),
            ],
            Container(
              decoration: BoxDecoration(
                color: context.ink,
                borderRadius: BorderRadius.circular(16),
              ),
              padding: const EdgeInsets.symmetric(vertical: 18, horizontal: 10),
              child: Semantics(
                label: context.phrase('Pairing symbols: {symbols}', {
                  'symbols': prompt.symbols,
                }),
                excludeSemantics: true,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    prompt.symbols,
                    style: const TextStyle(fontSize: 40),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 18),
            Row(
              children: [
                Expanded(
                  child: LinearProgressIndicator(
                    value: prompt.seconds / 30,
                    backgroundColor: context.line,
                    color: prompt.seconds < 6 ? context.amber : context.accent,
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
                const SizedBox(width: 16),
                Text(
                  context.phrase('{n}s left', {'n': prompt.seconds}),
                  semanticsLabel: prompt.seconds == 1
                      ? context.tr('1 second left')
                      : context.phrase('{n} seconds left', {
                          'n': prompt.seconds,
                        }),
                  style: _type(
                    14,
                    color: context.muted,
                  ).copyWith(fontFeatures: _digits),
                ),
              ],
            ),
            const SizedBox(height: 24),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(context.tr('They match')),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(context.tr('Cancel')),
            ),
          ],
        ),
      ),
    );
  }
}

class _Login extends StatefulWidget {
  const _Login(this.c, {super.key});
  final app.TimerController c;
  @override
  State<_Login> createState() => _LoginState();
}

class _LoginState extends State<_Login> {
  final username = TextEditingController(), password = TextEditingController();
  bool hidden = true;
  @override
  void dispose() {
    username.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (widget.c.busy) return;
    FocusScope.of(context).unfocus();
    await widget.c.login(username.text, password.text);
    if (mounted) password.clear();
  }

  @override
  Widget build(BuildContext context) {
    final setup = widget.c.setupRequired;
    final planningCenter = widget.c.canUsePlanningCenterAccount;
    if (widget.c.demoMode) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 28),
          _Heading(
            context.tr(setup ? 'Create administrator' : 'Sign in'),
            detail: context.tr(
              'Use the sample account to practice. Your own credentials stay private.',
            ),
          ),
          const SizedBox(height: 22),
          FilledButton.icon(
            onPressed: widget.c.busy
                ? null
                : () => widget.c.login('demo-operator', 'practice-only'),
            icon: const Icon(Icons.person_outline_rounded),
            label: Text(
              context.tr(setup ? 'Create demo account' : 'Sign in to demo'),
            ),
          ),
        ],
      );
    }
    return AutofillGroup(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 20),
          const Align(
            alignment: Alignment.centerLeft,
            child: TimerMark(size: 52),
          ),
          const SizedBox(height: 24),
          _Heading(
            setup ? context.tr('Create administrator') : context.tr('Sign in'),
            detail: setup
                ? context.tr(
                    'Set a username and password to manage this kiosk.',
                  )
                : context.tr(
                    widget.c.networkAfterLogin
                        ? 'Use a kiosk administrator account. Planning Center accounts do not work until the kiosk has a network.'
                        : planningCenter
                        ? 'Use a Planning Center account from the church that this kiosk belongs to.'
                        : widget.c.person != null
                        ? 'An administrator must connect this kiosk to Planning Center first. Use a kiosk account for now.'
                        : 'Use the account for this kiosk, separate from your Planning Center account.',
                  ),
          ),
          const SizedBox(height: 28),
          if (planningCenter) ...[
            FilledButton.icon(
              onPressed: widget.c.busy ? null : widget.c.signInToKiosk,
              icon: const Icon(Icons.login_rounded),
              label: Text(context.tr('Continue with Planning Center')),
            ),
            const SizedBox(height: 28),
            Text(
              context.tr('Or use a kiosk account'),
              style: _type(17, weight: FontWeight.w600),
            ),
            const SizedBox(height: 14),
          ],
          TextField(
            controller: username,
            autofillHints: const [AutofillHints.username],
            autocorrect: false,
            textInputAction: TextInputAction.next,
            decoration: InputDecoration(
              labelText: context.tr('Username'),
              prefixIcon: const Icon(Icons.person_outline_rounded),
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: password,
            obscureText: hidden,
            autocorrect: false,
            enableSuggestions: false,
            autofillHints: [
              setup ? AutofillHints.newPassword : AutofillHints.password,
            ],
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => submit(),
            decoration: InputDecoration(
              labelText: context.tr('Password'),
              prefixIcon: const Icon(Icons.lock_outline_rounded),
              suffixIcon: IconButton(
                tooltip: hidden
                    ? context.tr('Show password')
                    : context.tr('Hide password'),
                onPressed: () => setState(() => hidden = !hidden),
                icon: Icon(
                  hidden
                      ? Icons.visibility_outlined
                      : Icons.visibility_off_outlined,
                ),
              ),
            ),
          ),
          const SizedBox(height: 24),
          if (planningCenter)
            OutlinedButton(
              onPressed: widget.c.busy ? null : submit,
              child: Text(context.tr('Sign in')),
            )
          else
            FilledButton(
              onPressed: widget.c.busy ? null : submit,
              child: Text(
                setup ? context.tr('Create account') : context.tr('Sign in'),
              ),
            ),
        ],
      ),
    );
  }
}

/// A paired phone and display, drawn at any density without image assets.
class _Spotlight extends StatelessWidget {
  const _Spotlight();
  @override
  Widget build(BuildContext context) => SizedBox(
    height: MediaQuery.sizeOf(context).height < 680 ? 100 : 164,
    child: FittedBox(
      child: CustomPaint(
        size: const Size(340, 164),
        painter: _SpotlightPainter(context.palette),
      ),
    ),
  );
}

class _SpotlightPainter extends CustomPainter {
  const _SpotlightPainter(this.palette);
  final ColorScheme palette;
  @override
  void paint(Canvas canvas, Size size) {
    const center = Offset(170, 82);
    canvas.drawRect(
      Offset.zero & size,
      Paint()
        ..shader = RadialGradient(
          colors: [palette.surfaceContainerHighest, palette.surface],
        ).createShader(Rect.fromCircle(center: center, radius: 82)),
    );
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = palette.outlineVariant;
    for (final r in [104.0, 131.0, 159.0]) {
      canvas.drawOval(
        Rect.fromCenter(center: center, width: r * 2, height: r),
        stroke,
      );
    }
    for (final point in [
      const Offset(44, 100),
      const Offset(282, 48),
      const Offset(315, 115),
    ]) {
      canvas.drawCircle(
        point,
        3,
        Paint()..color = point.dx < 50 ? palette.secondary : palette.primary,
      );
    }
    void slab(
      double x,
      double y,
      double w,
      double h,
      double r,
      Color fill,
      Color outline,
    ) {
      final box = RRect.fromRectAndRadius(
        Rect.fromLTWH(x, y, w, h),
        Radius.circular(r),
      );
      canvas.drawRRect(box, Paint()..color = fill);
      canvas.drawRRect(
        box,
        stroke
          ..color = outline
          ..strokeWidth = 2,
      );
    }

    slab(153, 110, 18, 19, 2, palette.outlineVariant, palette.primary);
    slab(133, 128, 58, 2, 1, palette.primary, palette.primary);
    slab(83, 20, 158, 95, 10, palette.surface, palette.primary);
    canvas.save();
    canvas.translate(139, 40);
    _MarkPainter(palette).paint(canvas, const Size.square(46));
    canvas.restore();
    slab(114, 97, 96, 1, 1, palette.outlineVariant, palette.outlineVariant);
    slab(114, 97, 58, 1, 1, palette.primary, palette.primary);
    slab(218, 68, 45, 79, 9, palette.surfaceContainerHigh, palette.onSurface);
    slab(232, 74, 17, 1, 1, palette.onSurfaceVariant, palette.onSurfaceVariant);
    slab(227, 126, 27, 10, 5, palette.primary, palette.primary);
    final signal = Paint()
      ..color = palette.secondary
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3;
    for (final r in [8.0, 15.0]) {
      canvas.drawArc(
        Rect.fromCircle(center: const Offset(240, 109), radius: r),
        -2.32,
        1.5,
        false,
        signal,
      );
    }
    canvas.drawCircle(
      const Offset(240, 109),
      2.2,
      Paint()..color = palette.secondary,
    );
  }

  @override
  bool shouldRepaint(_SpotlightPainter oldDelegate) =>
      oldDelegate.palette != palette;
}

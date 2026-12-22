part of '../main.dart';

class _Discovery extends StatelessWidget {
  const _Discovery(this.c);
  final app.TimerController c;
  @override
  Widget build(BuildContext context) {
    final count = c.online.length;
    final newDevices = c.online.values.where((k) => !c.saved.containsKey(k.id));
    final empty = count == 0 && c.saved.isEmpty;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (empty || MediaQuery.sizeOf(context).height >= 680)
          const _Spotlight(),
        const SizedBox(height: 16),
        const _Heading(
          'Choose a kiosk',
          detail: 'Connect to the same Wi-Fi or local network as the TV.',
        ),
        const SizedBox(height: 22),
        Row(
          children: [
            Icon(
              c.scanning ? Icons.wifi_find_rounded : Icons.wifi_rounded,
              size: 21,
              color: _accent,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                count > 0
                    ? '$count kiosk${count == 1 ? '' : 's'} online'
                    : c.scanning
                    ? 'Searching nearby…'
                    : 'No kiosks online',
                style: _type(15, color: _accent, weight: FontWeight.w600),
              ),
            ),
            IconButton(
              tooltip: 'Search again',
              onPressed: c.busy ? null : c.scan,
              icon: const Icon(Icons.refresh_rounded),
            ),
          ],
        ),
        if (empty) ...[
          const Divider(height: 1, color: _line),
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(
              c.scanning
                  ? 'Your kiosks will appear here. You can also connect by hostname or IP address.'
                  : 'Make sure the kiosk is running and local network access is allowed. You can also enter its address below.',
              style: _type(15, color: _muted, height: 1.45),
            ),
          ),
        ],
        for (final saved in c.saved.values)
          _KioskRow(c, c.online[saved.id], saved),
        for (final kiosk in newDevices) _KioskRow(c, kiosk, null),
        if (!empty) const SizedBox(height: 10),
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
          label: const Text('Enter an address'),
        ),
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
    final name = _shortName(paired?.name ?? kiosk!.name);
    final host = kiosk?.address.authority;
    final status = kiosk == null
        ? 'Offline'
        : paired == null
        ? 'Tap to pair'
        : 'Paired';
    final color = kiosk == null
        ? _muted
        : paired == null
        ? _accent
        : _mint;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: _panel,
        borderRadius: BorderRadius.circular(20),
        clipBehavior: Clip.antiAlias,
        child: Row(
          children: [
            Expanded(
              child: InkWell(
                onTap: c.busy || kiosk == null
                    ? null
                    : () => paired == null
                          ? _pair(context, c, kiosk)
                          : c.select(kiosk),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 18, 8, 18),
                  child: Row(
                    children: [
                      Icon(Icons.tv_rounded, size: 28, color: color),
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
                      if (paired == null)
                        const Icon(Icons.chevron_right_rounded, color: _muted),
                    ],
                  ),
                ),
              ),
            ),
            if (paired != null)
              PopupMenuButton<String>(
                tooltip: 'Kiosk options',
                enabled: !c.busy,
                icon: const Icon(Icons.more_horiz_rounded),
                color: _layer,
                onSelected: (action) async {
                  if (action == 'identify' && kiosk != null) {
                    await _pair(context, c, kiosk, identify: true);
                  }
                  if (action == 'forget' &&
                      context.mounted &&
                      await _confirm(
                        context,
                        'Forget $name?',
                        'Remove this pairing and its session from this phone.',
                        action: 'Forget',
                        destructive: true,
                      )) {
                    await c.forget(paired.id);
                  }
                },
                itemBuilder: (_) => [
                  if (kiosk != null)
                    const PopupMenuItem(
                      value: 'identify',
                      child: Text('Identify TV'),
                    ),
                  const PopupMenuItem(
                    value: 'forget',
                    child: Text('Forget kiosk', style: TextStyle(color: _rose)),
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
        () => error = 'Enter a hostname or IP address, with an optional port.',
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
          fillColor: _ink,
          labelText: 'Hostname or IP',
          hintText: 'kiosk.local',
          helperText: 'For example, 192.168.1.50 or kiosk.local:8443',
          errorText: error,
        ),
      ),
      const SizedBox(height: 20),
      FilledButton(onPressed: submit, child: const Text('Connect')),
    ],
  );
}

Future<void> _pair(
  BuildContext context,
  app.TimerController c,
  Kiosk kiosk, {
  bool identify = false,
}) async {
  final prompt = await c.beginPair(kiosk);
  if (prompt == null) return;
  final matched =
      context.mounted &&
      await showDialog<bool>(
            context: context,
            barrierDismissible: false,
            builder: (_) => _Match(prompt),
          ) ==
          true;
  await c.finishPair(
    prompt,
    matched && prompt.seconds > 0,
    identifyOnly: identify,
  );
}

class _Match extends StatefulWidget {
  const _Match(this.prompt);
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
            const _Heading(
              'Match the TV',
              detail: 'Check the bottom-right corner of the TV. Continue only if all five symbols match in order.',
            ),
            const SizedBox(height: 22),
            Container(
              decoration: BoxDecoration(
                color: _ink,
                borderRadius: BorderRadius.circular(16),
              ),
              padding: const EdgeInsets.symmetric(vertical: 18, horizontal: 10),
              child: Semantics(
                label: 'Pairing symbols: ${prompt.symbols}',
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
                    backgroundColor: _line,
                    color: prompt.seconds < 6 ? _amber : _accent,
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
                const SizedBox(width: 16),
                Text(
                  '${prompt.seconds}s left',
                  semanticsLabel: '${prompt.seconds} seconds left',
                  style: _type(
                    14,
                    color: _muted,
                  ).copyWith(fontFeatures: _digits),
                ),
              ],
            ),
            const SizedBox(height: 24),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('They match'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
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
            setup ? 'Create administrator' : 'Sign in',
            detail: setup
                ? 'Set a username and password to manage this kiosk.'
                : 'Use the account for this kiosk, separate from your Planning Center account.',
          ),
          const SizedBox(height: 28),
          TextField(
            controller: username,
            autofillHints: const [AutofillHints.username],
            autocorrect: false,
            textInputAction: TextInputAction.next,
            decoration: const InputDecoration(
              labelText: 'Username',
              prefixIcon: Icon(Icons.person_outline_rounded),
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
              labelText: 'Password',
              prefixIcon: const Icon(Icons.lock_outline_rounded),
              suffixIcon: IconButton(
                tooltip: hidden ? 'Show password' : 'Hide password',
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
          FilledButton(
            onPressed: widget.c.busy ? null : submit,
            child: Text(setup ? 'Create account' : 'Sign in'),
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
    child: const FittedBox(
      child: CustomPaint(size: Size(340, 164), painter: _SpotlightPainter()),
    ),
  );
}

class _SpotlightPainter extends CustomPainter {
  const _SpotlightPainter();
  @override
  void paint(Canvas canvas, Size size) {
    const center = Offset(170, 82);
    canvas.drawRect(
      Offset.zero & size,
      Paint()
        ..shader = const RadialGradient(colors: [Color(0xff363969), _ink])
            .createShader(Rect.fromCircle(center: center, radius: 82)),
    );
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = _line;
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
        Paint()..color = point.dx < 50 ? _mint : _accent,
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

    slab(153, 110, 18, 19, 2, _line, _accent);
    slab(133, 128, 58, 2, 1, _accent, _accent);
    slab(83, 20, 158, 95, 10, _ink, _accent);
    canvas.save();
    canvas.translate(139, 40);
    const _MarkPainter().paint(canvas, const Size.square(46));
    canvas.restore();
    slab(114, 97, 96, 1, 1, _line, _line);
    slab(114, 97, 58, 1, 1, _accent, _accent);
    slab(218, 68, 45, 79, 9, _panel, _paper);
    slab(232, 74, 17, 1, 1, _muted, _muted);
    slab(227, 126, 27, 10, 5, _accent, _accent);
    final signal = Paint()
      ..color = _mint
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
    canvas.drawCircle(const Offset(240, 109), 2.2, Paint()..color = _mint);
  }

  @override
  bool shouldRepaint(_SpotlightPainter oldDelegate) => false;
}

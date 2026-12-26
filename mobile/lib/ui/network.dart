part of '../main.dart';

/// Kiosks nearby that can be set up without a code on a screen.
class _Nearby extends StatelessWidget {
  const _Nearby(this.c);
  final app.TimerController c;

  Future<void> _open(BuildContext context, app.NearbyKiosk kiosk) async {
    if (await _confirm(
      context,
      context.phrase('Set up {name}?', {'name': kiosk.name}),
      'Continue only if this kiosk is yours and it is next to you.',
      action: 'Continue',
    )) {
      await c.openNearby(kiosk);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _Heading(
        context.tr('Set up a kiosk without a screen'),
        detail: context.tr(
          'Turn the kiosk on, stand next to it and keep Bluetooth on. A new kiosk is ready for 15 minutes after it starts.',
        ),
      ),
      const SizedBox(height: 14),
      Row(
        children: [
          Icon(Icons.bluetooth_searching_rounded, color: context.accent),
          const SizedBox(width: 10),
          Expanded(
            child: Semantics(
              liveRegion: true,
              child: Text(
                context.tr(
                  c.nearby.isEmpty ? 'Searching nearby…' : 'Choose your kiosk',
                ),
                style: _type(
                  15,
                  color: context.accent,
                  weight: FontWeight.w600,
                ),
              ),
            ),
          ),
          IconButton(
            tooltip: context.tr('Search again'),
            onPressed: c.busy ? null : c.findNearby,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      const SizedBox(height: 8),
      const _NoPairing(),
      for (final kiosk in c.nearby)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: _Option(
            title: kiosk.name,
            detail: context.tr(
              kiosk.device == null ? 'Setup Wi-Fi' : 'Bluetooth',
            ),
            icon: kiosk.device == null
                ? Icons.wifi_tethering_rounded
                : Icons.bluetooth_rounded,
            onTap: c.busy ? null : () => _open(context, kiosk),
          ),
        ),
      const SizedBox(height: 8),
      Text(
        context.tr(
          'Without Bluetooth, join the open Wi-Fi “Service Timer” of the kiosk on this phone, then search again. Or connect the kiosk with an Ethernet cable.',
        ),
        style: _type(14, color: context.muted, height: 1.45),
      ),
    ],
  );
}

/// Some computers ask an iPhone for more than this app uses, and then iOS offers
/// to pair. The kiosk works without it.
class _NoPairing extends StatelessWidget {
  const _NoPairing();
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Text(
      context.tr(
        'No pairing is needed. If this phone asks to pair with the kiosk, tap Cancel.',
      ),
      style: _type(14, color: context.muted, height: 1.45),
    ),
  );
}

/// Gives a kiosk its Wi-Fi and shows how that went.
class _Network extends StatelessWidget {
  const _Network(this.c);
  final app.TimerController c;

  Future<void> _continue(BuildContext context) async {
    final next = await c.finishNetwork();
    if (next != null && context.mounted) {
      await _followLocator(context, c, next);
    }
  }

  @override
  Widget build(BuildContext context) {
    final network = c.network!;
    final ssid = switch (c.networkStep) {
      app.NetworkStep.handover => c.joining,
      _ => network.ssid,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 8),
        ...switch (c.networkStep) {
          app.NetworkStep.choose => _choose(context, network),
          app.NetworkStep.handover => _handover(context, ssid ?? ''),
          app.NetworkStep.joined => [
            _Heading(context.tr('The kiosk is connected'), detail: ssid),
            const SizedBox(height: 20),
            if (c.overBluetooth) ...[
              Text(
                context.tr(
                  'Setup continues over Bluetooth. To control the kiosk later, connect this phone to the same network.',
                ),
                style: _type(16, color: context.muted, height: 1.45),
              ),
              const SizedBox(height: 20),
            ],
            FilledButton(
              onPressed: c.busy ? null : () => _continue(context),
              child: Text(context.tr('Continue')),
            ),
          ],
        },
      ],
    );
  }

  List<Widget> _choose(BuildContext context, KioskNetwork network) => [
    _Heading(
      context.tr('Choose Wi-Fi for the kiosk'),
      detail: context.tr(
        c.overBluetooth ? 'These are the networks that the kiosk sees.' : 'These are the networks that the kiosk saw before it opened its setup Wi-Fi.',
      ),
    ),
    const SizedBox(height: 20),
    if (c.overBluetooth) const _NoPairing(),
    if (network.online) ...[
      Text(
        [
          context.tr('The kiosk already has a network.'),
          if (network.ssid != null) network.ssid!,
        ].join(' '),
        style: _type(16, color: context.mint, weight: FontWeight.w600),
      ),
      const SizedBox(height: 12),
      FilledButton(
        onPressed: c.busy ? null : () => _continue(context),
        child: Text(context.tr('Keep this network')),
      ),
      const SizedBox(height: 20),
    ],
    if (network.networks.isEmpty)
      Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: Text(
          context.tr('The kiosk found no Wi-Fi networks.'),
          style: _type(15, color: context.muted),
        ),
      ),
    for (final wifi in network.networks)
      Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: _Option(
          title: wifi.ssid,
          detail: [
            context.tr(switch (wifi.signal) {
              >= 60 => 'Strong signal',
              >= 35 => 'Fair signal',
              _ => 'Weak signal',
            }),
            context.tr(wifi.secured ? 'Password needed' : 'Open network'),
          ].join(' · '),
          icon: switch (wifi.signal) {
            >= 60 => Icons.wifi_rounded,
            >= 35 => Icons.wifi_2_bar_rounded,
            _ => Icons.wifi_1_bar_rounded,
          },
          trailing: wifi.secured
              ? Icons.lock_outline_rounded
              : Icons.chevron_right_rounded,
          onTap: c.busy ? null : () => _join(context, wifi),
        ),
      ),
    _Option(
      title: context.tr('Another network'),
      icon: Icons.add_rounded,
      onTap: c.busy ? null : () => _join(context, null),
    ),
    TextButton.icon(
      onPressed: c.busy ? null : c.refreshNetwork,
      icon: const Icon(Icons.refresh_rounded),
      label: Text(context.tr('Search again')),
    ),
  ];

  Future<void> _join(BuildContext context, WifiNetwork? wifi) async {
    final details = wifi?.secured == false
        ? (wifi!.ssid, '')
        : await _sheet<(String, String)>(
            context,
            wifi?.ssid ?? 'Connect kiosk to Wi-Fi',
            _VenueNetwork(
              ssid: wifi?.ssid,
              detail: c.overBluetooth
                  ? 'The kiosk uses this password to join. This phone does not keep it.'
                  : 'The setup Wi-Fi of the kiosk closes when it joins. This phone does not keep the password.',
            ),
            literalTitle: wifi != null,
          );
    if (details != null && context.mounted) {
      await c.joinNetwork(details.$1, details.$2);
    }
  }

  List<Widget> _handover(BuildContext context, String ssid) => [
    _Heading(
      context.phrase('Join {ssid} on this phone', {'ssid': ssid}),
      detail: context.tr(
        'The kiosk closed its setup Wi-Fi and is joining this network now.',
      ),
    ),
    const SizedBox(height: 20),
    for (final step in [
      'Open the Wi-Fi settings of this phone and join the same network.',
      'Come back here. The app finds the kiosk by itself.',
      'If the kiosk cannot join, its setup Wi-Fi returns after about a minute. Join that again to see why and to choose another network.',
    ])
      Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: Text(
          context.tr(step),
          style: _type(16, color: context.muted, height: 1.45),
        ),
      ),
    Text(
      context.tr('Looking for the kiosk…'),
      style: _type(15, color: context.accent, weight: FontWeight.w600),
    ),
    const SizedBox(height: 16),
    OutlinedButton.icon(
      onPressed: c.busy ? null : c.scan,
      icon: const Icon(Icons.refresh_rounded),
      label: Text(context.tr('Search again')),
    ),
  ];
}

/// Ways back to a paired kiosk that does not answer.
Future<void> _reconnect(BuildContext context, app.TimerController c) async {
  final choice = await _sheet<String>(
    context,
    'This kiosk does not answer',
    Builder(
      builder: (sheet) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            sheet.tr(
              'Check that the kiosk is on and that this phone uses the same network. If the kiosk lost its Wi-Fi, choose a new one here.',
            ),
            style: _type(15, color: sheet.muted, height: 1.45),
          ),
          const SizedBox(height: 16),
          for (final (value, title, detail, icon) in [
            (
              'scan',
              'Scan the code on its screen',
              'Without a network, the kiosk shows a code.',
              Icons.qr_code_scanner,
            ),
            (
              'nearby',
              'Find it nearby',
              'For a kiosk without a screen. Stand next to it.',
              Icons.bluetooth_searching_rounded,
            ),
            (
              'search',
              'Search again',
              'Look for it on this network.',
              Icons.refresh_rounded,
            ),
          ])
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _Option(
                title: sheet.tr(title),
                detail: sheet.tr(detail),
                icon: icon,
                onTap: () => Navigator.pop(sheet, value),
              ),
            ),
        ],
      ),
    ),
  );
  if (!context.mounted) return;
  switch (choice) {
    case 'scan':
      await _scanPairingQr(context, c);
    case 'nearby':
      await c.findNearby();
    case 'search':
      await c.scan();
  }
}

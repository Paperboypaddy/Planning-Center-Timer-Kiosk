part of '../main.dart';

const _cueTriggers = {
  'start': 'Item starts',
  'remaining': 'Time remaining',
  'overtime': 'Item goes overtime',
  'hold': 'Hold starts',
  'release': 'Hold ends',
};

const _cueActions = {
  'macro': 'Run macro',
  'timerStart': 'Start timer',
  'timerStop': 'Stop timer',
  'stage': 'Show stage message',
  'clear': 'Clear stage message',
};

const _cueIdLabels = {
  'macro': 'Macro ID',
  'timerStart': 'Timer ID',
  'timerStop': 'Timer ID',
};

String _cueDescription(BuildContext context, Json cue) => [
  context.tr(_cueTriggers[cue['when']] ?? ''),
  if (cue['seconds'] case final int seconds) formatDuration(seconds),
  context.tr(_cueActions[cue['action']] ?? ''),
  if (cue['value'] case final String value) value,
].join(' · ');

String _cueEvent(BuildContext context, Json event) {
  final label = switch (event['status']) {
    'sent' => 'Sent',
    'missed' => 'Missed',
    'failed' => 'Failed',
    _ => 'Next cue',
  };
  final time = DateTime.fromMillisecondsSinceEpoch(event['at'] as int);
  final cue = event['cue'] as Json;
  final items = context.session.controller.timer?.items ?? const <Json>[];
  final item = items.where((row) => row['id'] == cue['itemId']).firstOrNull;
  return [
    context.tr(label),
    TimeOfDay.fromDateTime(time).format(context),
    if (item?['title'] case final String title) title,
    _cueDescription(context, cue),
  ].join(' · ');
}

/// Keep the stop switch available even in focus mode, during a hold or when
/// the production panel is hidden. Control Lock and Observer mode still apply.
class _CueControls extends StatelessWidget {
  const _CueControls(this.c);
  final app.TimerController c;

  Future<void> _open(BuildContext context) async {
    final settings = await c.readCues();
    if (settings != null && context.mounted) {
      await _sheet<void>(context, 'ProPresenter cues', _CueList(c, settings));
    }
  }

  @override
  Widget build(BuildContext context) {
    final status = c.timer!.automation!;
    final enabled = status['enabled'] == true;
    final configured = status['configured'] == true;
    final problem = jsonList(status['recent'])
        .where(
          (event) => event['status'] == 'failed' || event['status'] == 'missed',
        )
        .firstOrNull;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(context.tr('Automatic cues')),
          subtitle: Text(
            context.tr(
              enabled
                  ? 'Cues on'
                  : configured
                  ? 'Cues off'
                  : 'No cues configured',
            ),
          ),
          value: enabled,
          onChanged:
              c.canUseOperatorControls &&
                  (enabled || (configured && c.canSendProductionCommand))
              ? c.enableCues
              : null,
        ),
        if (status['next'] case final Json next)
          Text(_cueEvent(context, next), style: _type(14)),
        if (problem != null)
          Text(
            _cueEvent(context, problem),
            style: _type(14, color: context.rose),
          ),
        OutlinedButton(
          onPressed: c.busy || c.reconnecting ? null : () => _open(context),
          child: Text(context.tr('ProPresenter cues')),
        ),
      ],
    );
  }
}

class _CueList extends StatefulWidget {
  const _CueList(this.c, this.settings);
  final app.TimerController c;
  final CueSettings settings;
  @override
  State<_CueList> createState() => _CueListState();
}

class _CueListState extends State<_CueList> {
  app.TimerController get c => widget.c;
  late CueSettings settings = widget.settings;
  String? notice;

  Future<void> _update(Future<CueSettings?> request, {String? success}) async {
    final result = await request;
    if (!mounted) return;
    setState(() {
      if (result != null) settings = result;
      notice = result == null ? c.message ?? 'Refresh and try again.' : success;
    });
  }

  Future<void> _connection() async {
    final connection = await _sheet<Json>(
      context,
      'ProPresenter connection',
      _CueConnection(settings.connection),
    );
    if (connection == null || !mounted) return;
    await _update(
      c.saveCueConnection(settings, connection.isEmpty ? null : connection),
    );
  }

  Future<void> _edit([Json? cue]) async {
    final result = await _sheet<Json>(
      context,
      cue == null ? 'Add cue' : 'Edit cue',
      _CueEditor(settings.items, cue),
    );
    if (result == null || !mounted) return;
    final cues = [...settings.cues];
    if (cue == null) {
      cues.add(result);
    } else if (result.isEmpty) {
      if (!await _confirm(
            context,
            'Remove cue?',
            _cueDescription(context, cue),
            action: 'Remove cue',
            destructive: true,
          ) ||
          !mounted) {
        return;
      }
      cues.remove(cue);
    } else {
      cues[cues.indexOf(cue)] = result;
    }
    await _update(c.saveCues(settings, cues));
  }

  Future<void> _test(Json cue) async {
    if (await _confirm(
          context,
          'Send to ProPresenter now?',
          '${_cueDescription(context, cue)}\n\n'
              '${context.tr('This runs the cue once, even when automatic cues are off.')}',
          action: 'Send now',
        ) &&
        mounted) {
      await _update(
        c.testCue(settings, cue['id'] as String),
        success: 'Test cue sent.',
      );
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: c,
    builder: (context, _) {
      final status = c.timer?.automation;
      final stale =
          settings.serviceId != c.timer?.data['id'] ||
          settings.revision != status?['revision'];
      final edit = !stale && c.canAdminister && c.canUseOperatorControls;
      final connection = settings.connection;
      final recent = jsonList(status?['recent']);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          if (notice != null || stale)
            Text(
              context.tr(
                stale
                    ? 'Cues changed. Refresh to see the latest settings.'
                    : notice!,
              ),
              style: _type(15, color: stale ? context.amber : context.paper),
            ),
          if (stale)
            OutlinedButton(
              onPressed: c.busy || c.reconnecting
                  ? null
                  : () => _update(c.readCues()),
              child: Text(context.tr('Refresh')),
            ),
          if (c.canAdminister) ...[
            _Option(
              title: context.tr('ProPresenter connection'),
              detail: connection == null
                  ? context.tr('Set up connection')
                  : '${connection['address']}:${connection['port']}',
              icon: Icons.settings_outlined,
              onTap: edit ? _connection : null,
            ),
            Text(
              context.tr('Saving changes turns off automatic cues.'),
              style: _type(14, color: context.muted),
            ),
            FilledButton(
              onPressed:
                  edit && settings.items.isNotEmpty && settings.cues.length < 50
                  ? () => _edit()
                  : null,
              child: Text(context.tr('Add cue')),
            ),
          ],
          if (settings.cues.isEmpty) Text(context.tr('No saved cues.')),
          for (final cue in settings.cues) ...[
            const Divider(),
            Text(
              settings.items[cue['itemId']] ??
                  '${context.tr('Unmatched item')} · ${cue['itemId']}',
              style: _type(16, weight: FontWeight.w700),
            ),
            Text(_cueDescription(context, cue)),
            if (c.canAdminister)
              Wrap(
                children: [
                  TextButton(
                    onPressed: edit ? () => _edit(cue) : null,
                    child: Text(context.tr('Edit cue')),
                  ),
                  TextButton(
                    onPressed:
                        edit &&
                            c.canSendProductionCommand &&
                            connection != null &&
                            c.timer?.held == false
                        ? () => _test(cue)
                        : null,
                    child: Text(context.tr('Send now')),
                  ),
                ],
              ),
          ],
          if (recent.isNotEmpty) ...[
            const Divider(),
            Text(
              context.tr('Recent cues'),
              style: _type(18, weight: FontWeight.w700),
            ),
            for (final event in recent)
              Text(
                _cueEvent(context, event),
                style: _type(
                  14,
                  color: event['status'] == 'sent'
                      ? context.muted
                      : context.rose,
                ),
              ),
          ],
        ],
      );
    },
  );
}

class _CueConnection extends StatefulWidget {
  const _CueConnection(this.connection);
  final Json? connection;
  @override
  State<_CueConnection> createState() => _CueConnectionState();
}

class _CueConnectionState extends State<_CueConnection> {
  late final address = TextEditingController(
    text: widget.connection?['address'] as String?,
  );
  late final port = TextEditingController(
    text: widget.connection?['port']?.toString(),
  );
  bool invalid = false;
  @override
  void dispose() {
    address.dispose();
    port.dispose();
    super.dispose();
  }

  void _save() {
    final host = address.text.trim();
    final parts = host.split('.').map(int.tryParse).toList();
    final number = int.tryParse(port.text);
    if (parts.length != 4 ||
        parts.any((n) => n == null || n < 0 || n > 255) ||
        parts.join('.') != host ||
        !(parts[0] == 10 ||
            parts[0] == 192 && parts[1] == 168 ||
            parts[0] == 172 && parts[1]! >= 16 && parts[1]! <= 31) ||
        number == null ||
        number < 1 ||
        number > 65535) {
      setState(() => invalid = true);
      return;
    }
    Navigator.pop<Json>(context, {'address': host, 'port': number});
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 12,
    children: [
      Text(
        context.tr(
          'Use the address and port in ProPresenter network settings. Cues travel unencrypted on the local network.',
        ),
      ),
      TextField(
        controller: address,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: context.tr('Private IPv4 address'),
        ),
      ),
      TextField(
        controller: port,
        keyboardType: TextInputType.number,
        decoration: InputDecoration(labelText: context.tr('Port')),
      ),
      if (invalid)
        Text(
          context.tr('Enter a private IPv4 address and port 1–65535.'),
          style: _type(14, color: context.rose),
        ),
      FilledButton(onPressed: _save, child: Text(context.tr('Save'))),
      if (widget.connection != null)
        TextButton(
          onPressed: () => Navigator.pop<Json>(context, {}),
          child: Text(context.tr('Remove connection')),
        ),
    ],
  );
}

class _CueEditor extends StatefulWidget {
  const _CueEditor(this.items, this.cue);
  final Map<String, String> items;
  final Json? cue;
  @override
  State<_CueEditor> createState() => _CueEditorState();
}

class _CueEditorState extends State<_CueEditor> {
  late String? itemId = widget.cue?['itemId'] as String?;
  late String trigger = widget.cue?['when'] as String? ?? 'start';
  late String action = widget.cue?['action'] as String? ?? 'macro';
  late final value = TextEditingController(
    text: widget.cue?['value'] as String?,
  );
  late final seconds = TextEditingController(
    text: widget.cue?['seconds']?.toString() ?? '60',
  );
  String? error;

  @override
  void dispose() {
    seconds.dispose();
    value.dispose();
    super.dispose();
  }

  void _save() {
    final left = int.tryParse(seconds.text);
    final text = value.text.trim();
    if (!widget.items.containsKey(itemId)) {
      setState(() => error = 'Choose a service item.');
    } else if (trigger == 'remaining' &&
        (left == null || left < 1 || left > 86400)) {
      setState(() => error = 'Enter 1–86400 seconds.');
    } else if (action == 'stage' && (text.isEmpty || text.runes.length > 180)) {
      setState(() => error = 'Enter 1–180 characters.');
    } else if (_cueIdLabels.containsKey(action) &&
        !RegExp(r'^[A-Za-z0-9_-]{1,80}$').hasMatch(text)) {
      setState(
        () => error = 'Use 1–80 letters, numbers, hyphens or underscores.',
      );
    } else {
      Navigator.pop<Json>(context, {
        if (widget.cue != null) 'id': widget.cue!['id'],
        'itemId': itemId,
        'when': trigger,
        if (trigger == 'remaining') 'seconds': left,
        'action': action,
        if (action != 'clear') 'value': text,
      });
    }
  }

  Widget _selector(
    String label,
    Map<String, String> options,
    String? selected,
    ValueChanged<String> onChanged,
  ) => Semantics(
    label: context.tr(label),
    child: DropdownButton<String>(
      isExpanded: true,
      value: options.containsKey(selected) ? selected : null,
      hint: Text(context.tr(label)),
      items: [
        for (final entry in options.entries)
          DropdownMenuItem(
            value: entry.key,
            child: Text(
              options == widget.items ? entry.value : context.tr(entry.value),
              overflow: TextOverflow.ellipsis,
            ),
          ),
      ],
      onChanged: (value) {
        if (value != null) setState(() => onChanged(value));
      },
    ),
  );

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 10,
    children: [
      _selector('Service item', widget.items, itemId, (id) => itemId = id),
      _selector('When', _cueTriggers, trigger, (key) => trigger = key),
      if (trigger == 'remaining')
        TextField(
          controller: seconds,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(labelText: context.tr('Seconds left')),
        ),
      _selector('Action', _cueActions, action, (key) {
        // Starting and stopping the same timer use the same ID.
        if (key != action &&
            (_cueIdLabels[key] == null ||
                _cueIdLabels[key] != _cueIdLabels[action])) {
          value.clear();
        }
        error = null;
        action = key;
      }),
      if (action != 'clear')
        TextField(
          controller: value,
          autocorrect: false,
          enableSuggestions: false,
          decoration: InputDecoration(
            labelText: context.tr(_cueIdLabels[action] ?? 'Stage message'),
          ),
        ),
      if (error != null)
        Text(context.tr(error!), style: _type(14, color: context.rose)),
      FilledButton(onPressed: _save, child: Text(context.tr('Save'))),
      if (widget.cue != null)
        TextButton(
          onPressed: () => Navigator.pop<Json>(context, {}),
          child: Text(context.tr('Remove cue')),
        ),
    ],
  );
}

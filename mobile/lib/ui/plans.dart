part of '../main.dart';

/// Saved services only include their display name. Imported plans also carry
/// structured service-type and date fields, which enable exact filters.
class _PlanPicker extends StatefulWidget {
  const _PlanPicker(
    this.rows, {
    this.loadedId,
    this.importing = false,
    this.sample = false,
  });
  final List<Json> rows;
  final Object? loadedId;
  final bool importing;
  final bool sample;
  @override
  State<_PlanPicker> createState() => _PlanPickerState();
}

class _PlanPickerState extends State<_PlanPicker> {
  String query = '';
  String? type;
  DateTime? day;

  String? _serviceType(Json row) {
    final label = row['typeName'] ?? row['serviceTypeName'];
    if (label != null) return label.toString();
    final name = row['name']?.toString() ?? '';
    return name.contains(' · ') ? name.split(' · ').first : null;
  }

  DateTime? _day(Json row) {
    final raw = row['sortDate'] ?? row['startsAt'];
    return raw == null ? null : DateTime.tryParse(raw.toString())?.toLocal();
  }

  String _dateLabel(Json row) {
    final date = _day(row);
    if (date != null) {
      return MaterialLocalizations.of(context).formatMediumDate(date);
    }
    return row['shortDates']?.toString() ?? '';
  }

  bool _matches(Json row) {
    if (type != null && _serviceType(row) != type) return false;
    final date = _day(row);
    if (day != null && (date == null || !DateUtils.isSameDay(day, date))) {
      return false;
    }
    return [
      row['name'],
      row['title'],
      _serviceType(row),
      row['shortDates'],
      row['sortDate'],
      _dateLabel(row),
    ].whereType<String>().join(' ').toLowerCase().contains(query);
  }

  @override
  Widget build(BuildContext context) {
    final types = widget.rows.map(_serviceType).whereType<String>().toSet();
    final days =
        widget.rows
            .map(_day)
            .whereType<DateTime>()
            .map(DateUtils.dateOnly)
            .toSet()
            .toList()
          ..sort();
    final visible = widget.rows.where(_matches).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!widget.importing) ...[
          FilledButton.icon(
            onPressed: () => Navigator.pop(context, '+'),
            icon: const Icon(Icons.add_rounded),
            label: Text(
              context.tr(
                widget.sample
                    ? 'Import sample plan'
                    : 'Import from Planning Center',
              ),
              textAlign: TextAlign.center,
            ),
          ),
          const SizedBox(height: 14),
        ],
        if (widget.rows.isNotEmpty) ...[
          TextField(
            decoration: InputDecoration(
              prefixIcon: const Icon(Icons.search_rounded),
              labelText: context.tr('Search name, date or type'),
              fillColor: context.ink,
            ),
            onChanged: (value) =>
                setState(() => query = value.trim().toLowerCase()),
          ),
          const SizedBox(height: 10),
          if (types.length > 1 || days.isNotEmpty)
            Wrap(
              spacing: 8,
              children: [
                if (types.length > 1)
                  PopupMenuButton<String>(
                    tooltip: context.tr('Service type'),
                    onSelected: (value) =>
                        setState(() => type = value.isEmpty ? null : value),
                    itemBuilder: (_) => [
                      PopupMenuItem(
                        value: '',
                        child: Text(context.tr('All types')),
                      ),
                      for (final t in types)
                        PopupMenuItem(value: t, child: Text(t)),
                    ],
                    child: _FilterLabel(
                      type ?? context.tr('All types'),
                      selected: type != null,
                    ),
                  ),
                if (days.isNotEmpty)
                  PopupMenuButton<int>(
                    tooltip: context.tr('Service date'),
                    onSelected: (value) =>
                        setState(() => day = value < 0 ? null : days[value]),
                    itemBuilder: (_) => [
                      PopupMenuItem(
                        value: -1,
                        child: Text(context.tr('All dates')),
                      ),
                      for (var i = 0; i < days.length; i++)
                        PopupMenuItem(
                          value: i,
                          child: Text(
                            MaterialLocalizations.of(context)
                                .formatMediumDate(days[i]),
                          ),
                        ),
                    ],
                    child: _FilterLabel(
                      day == null
                          ? context.tr('All dates')
                          : MaterialLocalizations.of(context)
                                .formatMediumDate(day!),
                      selected: day != null,
                    ),
                  ),
              ],
            ),
        ],
        if (visible.isEmpty)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(
              context.tr(
                widget.rows.isNotEmpty
                    ? 'No matching services.'
                    : widget.importing
                    ? 'No new upcoming plans.'
                    : 'No saved services yet. Import a plan to get started.',
              ),
              style: _type(16, color: context.muted),
            ),
          ),
        for (final row in visible)
          _Option(
            icon: widget.importing
                ? Icons.event_available_rounded
                : Icons.event_note_rounded,
            title: widget.importing
                ? _serviceType(row) ?? context.tr('Service')
                : row['name']?.toString() ?? context.tr('Untitled service'),
            detail: widget.importing
                ? [
                    _dateLabel(row),
                    if (row['shortDates'] != null &&
                        row['shortDates'] != _dateLabel(row))
                      row['shortDates'],
                    row['title'],
                  ].whereType<String>().where((s) => s.isNotEmpty).join(' · ')
                : row['id'] == widget.loadedId
                ? context.tr('Loaded')
                : null,
            trailing: widget.importing
                ? Icons.add_rounded
                : Icons.chevron_right_rounded,
            onTap: () => Navigator.pop(context, row['id'].toString()),
          ),
      ],
    );
  }
}

class _FilterLabel extends StatelessWidget {
  const _FilterLabel(this.title, {required this.selected});
  final String title;
  final bool selected;
  @override
  Widget build(BuildContext context) => Semantics(
    selected: selected,
    child: Container(
      constraints: const BoxConstraints(minHeight: 48),
      padding: const EdgeInsets.symmetric(horizontal: 10),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: Text(
              title,
              style: _type(
                15,
                color: selected ? context.accent : context.muted,
                weight: FontWeight.w600,
              ),
            ),
          ),
          const Icon(Icons.arrow_drop_down_rounded),
        ],
      ),
    ),
  );
}

part of '../main.dart';

const _ink = Color(0xff0C0E17);
const _panel = Color(0xff191D2B);
const _layer = Color(0xff24293D);
const _line = Color(0xff353B51);
const _paper = Color(0xffF6F7FF);
const _muted = Color(0xffADB5CF);
const _accent = Color(0xffABB4FF);
const _mint = Color(0xff71E1C4);
const _amber = Color(0xffFFCA77);
const _rose = Color(0xffFF919C);
const _digits = [FontFeature.tabularFigures()];

TextStyle _type(
  double size, {
  Color color = _paper,
  FontWeight weight = FontWeight.w400,
  double spacing = 0,
  double height = 1.32,
}) => TextStyle(
  fontSize: size,
  letterSpacing: spacing,
  color: color,
  fontWeight: weight,
  height: height,
);
String _shortName(String name) => name.replaceFirst('Service Timer · ', '');

ThemeData _theme() {
  final scheme =
      ColorScheme.fromSeed(
        seedColor: _accent,
        brightness: Brightness.dark,
      ).copyWith(
        surface: _ink,
        onSurface: _paper,
        primary: _accent,
        onPrimary: _ink,
        error: _rose,
        surfaceContainerHighest: _layer,
        surfaceContainerHigh: _panel,
        onSurfaceVariant: _muted,
        outline: _muted,
        outlineVariant: _line,
      );
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(16));
  final text = ThemeData(colorScheme: scheme).textTheme.labelLarge!
      .copyWith(fontSize: 16, fontWeight: FontWeight.w700, letterSpacing: -.2);
  return ThemeData(
    useMaterial3: true,
    brightness: Brightness.dark,
    colorScheme: scheme,
    scaffoldBackgroundColor: _ink,
    visualDensity: VisualDensity.standard,
    dividerColor: _line,
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: _panel,
      contentPadding: const EdgeInsets.symmetric(vertical: 18, horizontal: 16),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(16),
        borderSide: const BorderSide(color: _line),
      ),
      helperMaxLines: 4,
      errorMaxLines: 5,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        shape: shape,
        minimumSize: const Size(48, 56),
        textStyle: text,
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        shape: shape,
        minimumSize: const Size(48, 54),
        textStyle: text,
        side: const BorderSide(color: _line),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        minimumSize: const Size(48, 48),
        textStyle: text,
      ),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: _panel,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: _panel,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
    ),
  );
}

class _Dot extends StatelessWidget {
  const _Dot(this.color);
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
    width: 8,
    height: 8,
    decoration: BoxDecoration(shape: BoxShape.circle, color: color),
  );
}

class _Heading extends StatelessWidget {
  const _Heading(this.title, {this.detail});
  final String title;
  final String? detail;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Semantics(
        header: true,
        child: Text(
          title,
          style: _type(
            32,
            weight: FontWeight.w700,
            spacing: -1.1,
            height: 1.18,
          ),
        ),
      ),
      if (detail != null) ...[
        const SizedBox(height: 10),
        Text(detail!, style: _type(16, color: _muted, height: 1.45)),
      ],
    ],
  );
}

/// Shared vector artwork for the launcher, the app header and the TV illustration.
class TimerMark extends StatelessWidget {
  const TimerMark({super.key, required this.size});
  final double size;
  @override
  Widget build(BuildContext context) =>
      CustomPaint(size: Size.square(size), painter: const _MarkPainter());
}

class _MarkPainter extends CustomPainter {
  const _MarkPainter();
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 100);
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 11
      ..strokeCap = StrokeCap.round
      ..color = _accent;
    canvas.drawArc(
      const Rect.fromLTWH(7, 7, 86, 86),
      -math.pi / 2,
      1.56 * math.pi,
      false,
      stroke,
    );
    canvas.drawCircle(const Offset(22, 18), 6, Paint()..color = _mint);
    final triangle = Path()
      ..moveTo(40, 34)
      ..quadraticBezierTo(40, 30, 44, 32)
      ..lineTo(69, 47)
      ..quadraticBezierTo(74, 50, 69, 53)
      ..lineTo(44, 68)
      ..quadraticBezierTo(40, 70, 40, 66)
      ..close();
    canvas.drawPath(triangle, Paint()..color = _paper);
  }

  @override
  bool shouldRepaint(_MarkPainter oldDelegate) => false;
}

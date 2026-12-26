part of '../main.dart';

const _digits = [FontFeature.tabularFigures()];

TextStyle _type(
  double size, {
  Color? color,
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

extension _Palette on BuildContext {
  ColorScheme get palette => Theme.of(this).colorScheme;
  Color get ink => palette.surface;
  Color get panel => palette.surfaceContainerHigh;
  Color get layer => palette.surfaceContainerHighest;
  Color get line => palette.outlineVariant;
  Color get paper => palette.onSurface;
  Color get muted => palette.onSurfaceVariant;
  Color get accent => palette.primary;
  Color get mint => palette.secondary;
  Color get amber => palette.tertiary;
  Color get rose => palette.error;
}

ThemeData _theme(OperatorSettings settings, Brightness brightness) {
  final light = brightness == Brightness.light;
  final black = settings.theme == OperatorTheme.amoled;
  final distinct = settings.colorblind;
  final ink = light
      ? const Color(0xffF5F6FD)
      : black
      ? Colors.black
      : const Color(0xff0C0E17);
  final panel = light
      ? Colors.white
      : black
      ? const Color(0xff101014)
      : const Color(0xff191D2B);
  final layer = light ? const Color(0xffE7EAFF) : const Color(0xff24293D);
  final line = light ? const Color(0xffC9CDDF) : const Color(0xff353B51);
  final accent = light ? const Color(0xff444AB2) : const Color(0xffABB4FF);
  final scheme = ColorScheme.fromSeed(seedColor: accent, brightness: brightness)
      .copyWith(
        surface: ink,
        onSurface: light ? const Color(0xff181B2F) : const Color(0xffF6F7FF),
        primary: accent,
        onPrimary: light ? Colors.white : ink,
        secondary: distinct
            ? (light ? const Color(0xff00639D) : const Color(0xff69CAFF))
            : (light ? const Color(0xff006C54) : const Color(0xff71E1C4)),
        tertiary: light ? const Color(0xff855100) : const Color(0xffFFCA77),
        error: distinct
            ? (light ? const Color(0xff8C297D) : const Color(0xffF3A4E0))
            : (light ? const Color(0xffA42A42) : const Color(0xffFF919C)),
        surfaceContainerHighest: layer,
        surfaceContainerHigh: panel,
        onSurfaceVariant: light
            ? const Color(0xff515B78)
            : const Color(0xffADB5CF),
        outline: light ? const Color(0xff707A98) : const Color(0xffADB5CF),
        outlineVariant: line,
      );
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(16));
  final text = ThemeData(colorScheme: scheme).textTheme.labelLarge!
      .copyWith(fontSize: 16, fontWeight: FontWeight.w700, letterSpacing: -.2);
  return ThemeData(
    useMaterial3: true,
    brightness: brightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: ink,
    visualDensity: VisualDensity.standard,
    dividerColor: line,
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: panel,
      contentPadding: const EdgeInsets.symmetric(vertical: 18, horizontal: 16),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(16),
        borderSide: BorderSide(color: line),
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
        side: BorderSide(color: line),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        minimumSize: const Size(48, 48),
        textStyle: text,
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: panel,
      surfaceTintColor: Colors.transparent,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: panel,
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
        Text(detail!, style: _type(16, color: context.muted, height: 1.45)),
      ],
    ],
  );
}

/// Shared vector artwork for the launcher, the app header and the TV illustration.
class TimerMark extends StatelessWidget {
  const TimerMark({super.key, required this.size});
  final double size;
  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: _MarkPainter(context.palette),
  );
}

class _MarkPainter extends CustomPainter {
  const _MarkPainter(this.palette);
  final ColorScheme palette;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 100);
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 11
      ..strokeCap = StrokeCap.round
      ..color = palette.primary;
    canvas.drawArc(
      const Rect.fromLTWH(7, 7, 86, 86),
      -math.pi / 2,
      1.56 * math.pi,
      false,
      stroke,
    );
    canvas.drawCircle(
      const Offset(22, 18),
      6,
      Paint()..color = palette.secondary,
    );
    final triangle = Path()
      ..moveTo(40, 34)
      ..quadraticBezierTo(40, 30, 44, 32)
      ..lineTo(69, 47)
      ..quadraticBezierTo(74, 50, 69, 53)
      ..lineTo(44, 68)
      ..quadraticBezierTo(40, 70, 40, 66)
      ..close();
    canvas.drawPath(triangle, Paint()..color = palette.onSurface);
  }

  @override
  bool shouldRepaint(_MarkPainter oldDelegate) =>
      oldDelegate.palette != palette;
}

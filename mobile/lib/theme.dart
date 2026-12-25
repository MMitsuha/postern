import 'package:material_ui/material_ui.dart';

@immutable
class PosternColors extends ThemeExtension<PosternColors> {
  final Color canvas;
  final Color rail;
  final Color surface;
  final Color elevated;
  final Color hover;
  final Color border;
  final Color borderSubtle;
  final Color borderStrong;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;
  final Color textFaint;
  final Color accent;
  final Color accentHover;
  final Color accentText;
  final Color accentSoft;
  final Color accentBorder;
  final Color primaryBg;
  final Color primaryHover;
  final Color primaryFg;
  final Color success;
  final Color successSoft;
  final Color warning;
  final Color warningSoft;
  final Color danger;
  final Color dangerSoft;
  final Color dangerBorder;

  const PosternColors({
    required this.canvas,
    required this.rail,
    required this.surface,
    required this.elevated,
    required this.hover,
    required this.border,
    required this.borderSubtle,
    required this.borderStrong,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.textFaint,
    required this.accent,
    required this.accentHover,
    required this.accentText,
    required this.accentSoft,
    required this.accentBorder,
    required this.primaryBg,
    required this.primaryHover,
    required this.primaryFg,
    required this.success,
    required this.successSoft,
    required this.warning,
    required this.warningSoft,
    required this.danger,
    required this.dangerSoft,
    required this.dangerBorder,
  });

  // Obsidian Slate Vault (Dark)
  static const dark = PosternColors(
    canvas: Color(0xFF0E1117),
    rail: Color(0xFF111622),
    surface: Color(0xFF161B26),
    elevated: Color(0xFF1C2333),
    hover: Color(0xFF232C40),
    border: Color(0xFF273145),
    borderSubtle: Color(0xFF1E2638),
    borderStrong: Color(0xFF3A4763),
    textPrimary: Color(0xFFF0F4FC),
    textSecondary: Color(0xFFC2CBE0),
    textMuted: Color(0xFF8592AD),
    textFaint: Color(0xFF63708B),
    accent: Color(0xFF14B8A6),
    accentHover: Color(0xFF2DD4BF),
    accentText: Color(0xFF2DD4BF),
    accentSoft: Color(0x2414B8A6),
    accentBorder: Color(0x5C2DD4BF),
    primaryBg: Color(0xFF14B8A6),
    primaryHover: Color(0xFF2DD4BF),
    primaryFg: Color(0xFF041F1E),
    success: Color(0xFF22C55E),
    successSoft: Color(0x2422C55E),
    warning: Color(0xFFF59E0B),
    warningSoft: Color(0x24F59E0B),
    danger: Color(0xFFF87171),
    dangerSoft: Color(0x24F87171),
    dangerBorder: Color(0x73F87171),
  );

  // Precision Daylight Vault (Light)
  static const light = PosternColors(
    canvas: Color(0xFFF3F5F9),
    rail: Color(0xFFEAEFF6),
    surface: Color(0xFFFFFFFF),
    elevated: Color(0xFFF6F8FC),
    hover: Color(0xFFE5EBF4),
    border: Color(0xFFD4DCE8),
    borderSubtle: Color(0xFFE5EAF2),
    borderStrong: Color(0xFFB4C1D4),
    textPrimary: Color(0xFF111827),
    textSecondary: Color(0xFF334155),
    textMuted: Color(0xFF64748B),
    textFaint: Color(0xFF94A3B8),
    accent: Color(0xFF0F766E),
    accentHover: Color(0xFF0D9488),
    accentText: Color(0xFF0F766E),
    accentSoft: Color(0x1A0F766E),
    accentBorder: Color(0x590F766E),
    primaryBg: Color(0xFF0F766E),
    primaryHover: Color(0xFF115E59),
    primaryFg: Color(0xFFFFFFFF),
    success: Color(0xFF15803D),
    successSoft: Color(0x1C15803D),
    warning: Color(0xFFB45309),
    warningSoft: Color(0x1CB45309),
    danger: Color(0xFFDC2626),
    dangerSoft: Color(0xFFFEF2F2),
    dangerBorder: Color(0x66DC2626),
  );

  static PosternColors of(BuildContext context) {
    final theme = Theme.of(context);
    return theme.extension<PosternColors>() ??
        (theme.brightness == Brightness.dark ? dark : light);
  }

  @override
  PosternColors copyWith({
    Color? canvas,
    Color? rail,
    Color? surface,
    Color? elevated,
    Color? hover,
    Color? border,
    Color? borderSubtle,
    Color? borderStrong,
    Color? textPrimary,
    Color? textSecondary,
    Color? textMuted,
    Color? textFaint,
    Color? accent,
    Color? accentHover,
    Color? accentText,
    Color? accentSoft,
    Color? accentBorder,
    Color? primaryBg,
    Color? primaryHover,
    Color? primaryFg,
    Color? success,
    Color? successSoft,
    Color? warning,
    Color? warningSoft,
    Color? danger,
    Color? dangerSoft,
    Color? dangerBorder,
  }) => PosternColors(
    canvas: canvas ?? this.canvas,
    rail: rail ?? this.rail,
    surface: surface ?? this.surface,
    elevated: elevated ?? this.elevated,
    hover: hover ?? this.hover,
    border: border ?? this.border,
    borderSubtle: borderSubtle ?? this.borderSubtle,
    borderStrong: borderStrong ?? this.borderStrong,
    textPrimary: textPrimary ?? this.textPrimary,
    textSecondary: textSecondary ?? this.textSecondary,
    textMuted: textMuted ?? this.textMuted,
    textFaint: textFaint ?? this.textFaint,
    accent: accent ?? this.accent,
    accentHover: accentHover ?? this.accentHover,
    accentText: accentText ?? this.accentText,
    accentSoft: accentSoft ?? this.accentSoft,
    accentBorder: accentBorder ?? this.accentBorder,
    primaryBg: primaryBg ?? this.primaryBg,
    primaryHover: primaryHover ?? this.primaryHover,
    primaryFg: primaryFg ?? this.primaryFg,
    success: success ?? this.success,
    successSoft: successSoft ?? this.successSoft,
    warning: warning ?? this.warning,
    warningSoft: warningSoft ?? this.warningSoft,
    danger: danger ?? this.danger,
    dangerSoft: dangerSoft ?? this.dangerSoft,
    dangerBorder: dangerBorder ?? this.dangerBorder,
  );

  @override
  PosternColors lerp(PosternColors? other, double t) {
    if (other is! PosternColors) return this;
    return PosternColors(
      canvas: Color.lerp(canvas, other.canvas, t)!,
      rail: Color.lerp(rail, other.rail, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      elevated: Color.lerp(elevated, other.elevated, t)!,
      hover: Color.lerp(hover, other.hover, t)!,
      border: Color.lerp(border, other.border, t)!,
      borderSubtle: Color.lerp(borderSubtle, other.borderSubtle, t)!,
      borderStrong: Color.lerp(borderStrong, other.borderStrong, t)!,
      textPrimary: Color.lerp(textPrimary, other.textPrimary, t)!,
      textSecondary: Color.lerp(textSecondary, other.textSecondary, t)!,
      textMuted: Color.lerp(textMuted, other.textMuted, t)!,
      textFaint: Color.lerp(textFaint, other.textFaint, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      accentHover: Color.lerp(accentHover, other.accentHover, t)!,
      accentText: Color.lerp(accentText, other.accentText, t)!,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t)!,
      accentBorder: Color.lerp(accentBorder, other.accentBorder, t)!,
      primaryBg: Color.lerp(primaryBg, other.primaryBg, t)!,
      primaryHover: Color.lerp(primaryHover, other.primaryHover, t)!,
      primaryFg: Color.lerp(primaryFg, other.primaryFg, t)!,
      success: Color.lerp(success, other.success, t)!,
      successSoft: Color.lerp(successSoft, other.successSoft, t)!,
      warning: Color.lerp(warning, other.warning, t)!,
      warningSoft: Color.lerp(warningSoft, other.warningSoft, t)!,
      danger: Color.lerp(danger, other.danger, t)!,
      dangerSoft: Color.lerp(dangerSoft, other.dangerSoft, t)!,
      dangerBorder: Color.lerp(dangerBorder, other.dangerBorder, t)!,
    );
  }
}

abstract final class PosternTheme {
  static const monoFontFamily = 'monospace';
  static const monoFallback = <String>[
    'Menlo',
    'SF Mono',
    'Roboto Mono',
    'Consolas',
    'monospace',
  ];

  static TextStyle monoStyle({
    double fontSize = 13,
    FontWeight fontWeight = FontWeight.w400,
    Color? color,
    double? height,
  }) => TextStyle(
    fontFamily: monoFontFamily,
    fontFamilyFallback: monoFallback,
    fontSize: fontSize,
    fontWeight: fontWeight,
    color: color,
    height: height,
  );

  static ThemeData light() => _build(Brightness.light, PosternColors.light);

  static ThemeData dark() => _build(Brightness.dark, PosternColors.dark);

  static ThemeData _build(Brightness brightness, PosternColors c) {
    final isDark = brightness == Brightness.dark;
    final colorScheme = ColorScheme(
      brightness: brightness,
      primary: c.primaryBg,
      onPrimary: c.primaryFg,
      primaryContainer: c.accentSoft,
      onPrimaryContainer: c.accentText,
      secondary: c.accent,
      onSecondary: c.primaryFg,
      secondaryContainer: c.accentSoft,
      onSecondaryContainer: c.accentText,
      tertiary: c.warning,
      onTertiary: isDark ? const Color(0xFF1F1604) : const Color(0xFFFFFFFF),
      error: c.danger,
      onError: isDark ? const Color(0xFF1F0808) : const Color(0xFFFFFFFF),
      errorContainer: c.dangerSoft,
      onErrorContainer: c.danger,
      surface: c.surface,
      onSurface: c.textPrimary,
      surfaceContainerLowest: c.canvas,
      surfaceContainerLow: c.rail,
      surfaceContainer: c.surface,
      surfaceContainerHigh: c.elevated,
      surfaceContainerHighest: c.hover,
      onSurfaceVariant: c.textMuted,
      outline: c.border,
      outlineVariant: c.borderSubtle,
      shadow: isDark ? const Color(0x99000000) : const Color(0x1F0F172A),
      scrim: isDark ? const Color(0xAD06090F) : const Color(0x660F172A),
      inverseSurface: isDark ? const Color(0xFFF0F4FC) : const Color(0xFF161B26),
      onInverseSurface: isDark
          ? const Color(0xFF111827)
          : const Color(0xFFF0F4FC),
      inversePrimary: c.accentHover,
      surfaceTint: Colors.transparent,
    );

    final baseBorder = OutlineInputBorder(
      borderRadius: const BorderRadius.all(Radius.circular(10)),
      borderSide: BorderSide(color: c.border),
    );

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: c.canvas,
      canvasColor: c.canvas,
      dividerColor: c.borderSubtle,
      extensions: <ThemeExtension<dynamic>>[c],
      appBarTheme: AppBarThemeData(
        backgroundColor: c.rail,
        foregroundColor: c.textPrimary,
        elevation: 0,
        scrolledUnderElevation: 0,
        surfaceTintColor: Colors.transparent,
        centerTitle: false,
        iconTheme: IconThemeData(color: c.textSecondary, size: 22),
        actionsIconTheme: IconThemeData(color: c.textSecondary, size: 22),
        shape: Border(bottom: BorderSide(color: c.borderSubtle)),
        titleTextStyle: TextStyle(
          color: c.textPrimary,
          fontSize: 17,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.25,
        ),
      ),
      cardTheme: CardThemeData(
        color: c.surface,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.all(Radius.circular(12)),
          side: BorderSide(color: c.border),
        ),
      ),
      inputDecorationTheme: InputDecorationThemeData(
        filled: true,
        fillColor: c.elevated,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 14,
          vertical: 14,
        ),
        hintStyle: TextStyle(color: c.textFaint, fontSize: 14),
        labelStyle: TextStyle(color: c.textMuted, fontSize: 14),
        floatingLabelStyle: TextStyle(
          color: c.accentText,
          fontSize: 13.5,
          fontWeight: FontWeight.w500,
        ),
        prefixIconColor: c.textMuted,
        suffixIconColor: c.textMuted,
        border: baseBorder,
        enabledBorder: baseBorder,
        disabledBorder: OutlineInputBorder(
          borderRadius: const BorderRadius.all(Radius.circular(10)),
          borderSide: BorderSide(color: c.borderSubtle),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: const BorderRadius.all(Radius.circular(10)),
          borderSide: BorderSide(color: c.accent, width: 1.6),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: const BorderRadius.all(Radius.circular(10)),
          borderSide: BorderSide(color: c.danger),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: const BorderRadius.all(Radius.circular(10)),
          borderSide: BorderSide(color: c.danger, width: 1.6),
        ),
        errorStyle: TextStyle(color: c.danger, fontSize: 12.5),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: c.primaryBg,
          foregroundColor: c.primaryFg,
          disabledBackgroundColor: c.border,
          disabledForegroundColor: c.textMuted,
          elevation: 0,
          minimumSize: const Size(0, 46),
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
          shape: const RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(10)),
          ),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: c.textPrimary,
          backgroundColor: c.surface,
          side: BorderSide(color: c.border),
          minimumSize: const Size(0, 44),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
          shape: const RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(10)),
          ),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: c.accentText,
          shape: const RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(8)),
          ),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.selected)) return c.accentSoft;
            return c.elevated;
          }),
          foregroundColor: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.selected)) return c.accentText;
            return c.textSecondary;
          }),
          side: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.selected)) {
              return BorderSide(color: c.accentBorder);
            }
            return BorderSide(color: c.border);
          }),
          shape: const WidgetStatePropertyAll(
            RoundedRectangleBorder(
              borderRadius: BorderRadius.all(Radius.circular(10)),
            ),
          ),
          textStyle: const WidgetStatePropertyAll(
            TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
          ),
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: c.surface,
        selectedColor: c.accentSoft,
        disabledColor: c.elevated,
        checkmarkColor: c.accentText,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        pressElevation: 0,
        side: BorderSide(color: c.border),
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(999)),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        labelStyle: TextStyle(
          color: c.textSecondary,
          fontSize: 13,
          fontWeight: FontWeight.w500,
        ),
        secondaryLabelStyle: TextStyle(
          color: c.accentText,
          fontSize: 13,
          fontWeight: FontWeight.w600,
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: c.surface,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.all(Radius.circular(14)),
          side: BorderSide(color: c.border),
        ),
        titleTextStyle: TextStyle(
          color: c.textPrimary,
          fontSize: 18,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.2,
        ),
        contentTextStyle: TextStyle(
          color: c.textSecondary,
          fontSize: 14,
          height: 1.5,
        ),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: c.surface,
        surfaceTintColor: Colors.transparent,
        elevation: 6,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.all(Radius.circular(12)),
          side: BorderSide(color: c.border),
        ),
        textStyle: TextStyle(color: c.textPrimary, fontSize: 14),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: isDark ? c.elevated : const Color(0xFF161B26),
        contentTextStyle: const TextStyle(
          color: Color(0xFFF0F4FC),
          fontSize: 13.5,
        ),
        behavior: SnackBarBehavior.floating,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.all(Radius.circular(10)),
          side: BorderSide(
            color: isDark ? c.borderStrong : const Color(0xFF273145),
          ),
        ),
      ),
      dividerTheme: DividerThemeData(
        color: c.borderSubtle,
        thickness: 1,
        space: 1,
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: c.accent,
        linearTrackColor: c.borderSubtle,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) return c.primaryFg;
          return c.textMuted;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) return c.accent;
          return c.elevated;
        }),
        trackOutlineColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) return Colors.transparent;
          return c.border;
        }),
      ),
    );
  }
}

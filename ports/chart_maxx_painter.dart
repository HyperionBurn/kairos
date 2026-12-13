/// Flutter CustomPainter reference adapter for ChartMaxx's DisplayList.
///
/// 100% parity with `src/core/types.ts` RenderCommand union:
/// Clear, Clip, Unclip, Rect, Line (with dash), Polyline (with dash),
/// Polygon (fill + stroke), GradientArea, Circle, and Text (alpha + baseline).
library chart_maxx_flutter;

import 'dart:ui' as ui;
import 'package:flutter/widgets.dart';

sealed class RenderCommand {
  const RenderCommand();
}

final class ClearCmd extends RenderCommand {
  final Color color;
  const ClearCmd(this.color);
}

final class ClipCmd extends RenderCommand {
  final Rect rect;
  const ClipCmd(this.rect);
}

final class UnclipCmd extends RenderCommand {
  const UnclipCmd();
}

final class RectCmd extends RenderCommand {
  final Rect rect;
  final Color? fill;
  final Color? stroke;
  final double lineWidth;
  final double radius;
  final double alpha;
  const RectCmd(
    this.rect, {
    this.fill,
    this.stroke,
    this.lineWidth = 1.0,
    this.radius = 0.0,
    this.alpha = 1.0,
  });
}

final class LineCmd extends RenderCommand {
  final Offset p1;
  final Offset p2;
  final Color stroke;
  final double lineWidth;
  final List<double>? dash;
  final double alpha;
  const LineCmd(
    this.p1,
    this.p2,
    this.stroke, {
    this.lineWidth = 1.0,
    this.dash,
    this.alpha = 1.0,
  });
}

final class PolylineCmd extends RenderCommand {
  final List<Offset> points;
  final Color stroke;
  final double lineWidth;
  final List<double>? dash;
  final double alpha;
  const PolylineCmd(
    this.points,
    this.stroke, {
    this.lineWidth = 1.5,
    this.dash,
    this.alpha = 1.0,
  });
}

final class PolygonCmd extends RenderCommand {
  final List<Offset> points;
  final Color fill;
  final Color? stroke;
  final double lineWidth;
  final double alpha;
  const PolygonCmd(
    this.points,
    this.fill, {
    this.stroke,
    this.lineWidth = 1.0,
    this.alpha = 1.0,
  });
}

final class GradientAreaCmd extends RenderCommand {
  final List<Offset> points;
  final double baselineY;
  final Color topColor;
  final Color bottomColor;
  final Color? stroke;
  final double lineWidth;
  const GradientAreaCmd(
    this.points, {
    required this.baselineY,
    required this.topColor,
    required this.bottomColor,
    this.stroke,
    this.lineWidth = 2.0,
  });
}

final class CircleCmd extends RenderCommand {
  final Offset center;
  final double radius;
  final Color? fill;
  final Color? stroke;
  final double lineWidth;
  final double alpha;
  const CircleCmd(
    this.center,
    this.radius, {
    this.fill,
    this.stroke,
    this.lineWidth = 1.0,
    this.alpha = 1.0,
  });
}

enum TextVAlign { top, middle, bottom, alphabetic }

enum FontToken { mono11, mono10, sans11, sans10 }

final class TextCmd extends RenderCommand {
  final Offset position;
  final String text;
  final Color color;
  final FontToken font;
  final TextAlign align;
  final TextVAlign baseline;
  final double alpha;
  const TextCmd(
    this.position,
    this.text,
    this.color,
    this.font, {
    this.align = TextAlign.left,
    this.baseline = TextVAlign.alphabetic,
    this.alpha = 1.0,
  });
}

class ChartMaxxPainter extends CustomPainter {
  final List<RenderCommand> commands;
  const ChartMaxxPainter(this.commands);

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    final paint = Paint()..isAntiAlias = true;
    var clipDepth = 0;

    for (final cmd in commands) {
      switch (cmd) {
        case ClearCmd(:final color):
          paint
            ..shader = null
            ..style = PaintingStyle.fill
            ..color = color;
          canvas.drawRect(Offset.zero & size, paint);

        case ClipCmd(:final rect):
          canvas.save();
          canvas.clipRect(rect);
          clipDepth++;

        case UnclipCmd():
          if (clipDepth > 0) {
            canvas.restore();
            clipDepth--;
          }

        case RectCmd(:final rect, :final fill, :final stroke, :final lineWidth, :final radius, :final alpha):
          paint.shader = null;
          final rrect = radius > 0 ? RRect.fromRectAndRadius(rect, Radius.circular(radius)) : null;
          if (fill != null) {
            paint
              ..style = PaintingStyle.fill
              ..color = fill.withValues(alpha: fill.a * alpha);
            rrect != null ? canvas.drawRRect(rrect, paint) : canvas.drawRect(rect, paint);
          }
          if (stroke != null) {
            paint
              ..style = PaintingStyle.stroke
              ..strokeWidth = lineWidth
              ..color = stroke.withValues(alpha: stroke.a * alpha);
            rrect != null ? canvas.drawRRect(rrect, paint) : canvas.drawRect(rect, paint);
          }

        case LineCmd(:final p1, :final p2, :final stroke, :final lineWidth, :final dash, :final alpha):
          paint
            ..shader = null
            ..style = PaintingStyle.stroke
            ..strokeWidth = lineWidth
            ..color = stroke.withValues(alpha: stroke.a * alpha);
          final path = Path()
            ..moveTo(p1.dx, p1.dy)
            ..lineTo(p2.dx, p2.dy);
          _drawPathWithDash(canvas, path, paint, dash);
          paint
            ..strokeJoin = StrokeJoin.miter
            ..strokeCap = StrokeCap.butt;

        case PolylineCmd(:final points, :final stroke, :final lineWidth, :final dash, :final alpha):
          if (points.length < 2) break;
          final path = Path()..moveTo(points.first.dx, points.first.dy);
          for (var i = 1; i < points.length; i++) {
            path.lineTo(points[i].dx, points[i].dy);
          }
          paint
            ..shader = null
            ..style = PaintingStyle.stroke
            ..strokeWidth = lineWidth
            ..strokeJoin = StrokeJoin.round
            ..strokeCap = StrokeCap.round
            ..color = stroke.withValues(alpha: stroke.a * alpha);
          _drawPathWithDash(canvas, path, paint, dash);
          paint
            ..strokeJoin = StrokeJoin.miter
            ..strokeCap = StrokeCap.butt;

        case PolygonCmd(:final points, :final fill, :final stroke, :final lineWidth, :final alpha):
          if (points.length < 3) break;
          final path = Path()..moveTo(points.first.dx, points.first.dy);
          for (var i = 1; i < points.length; i++) {
            path.lineTo(points[i].dx, points[i].dy);
          }
          path.close();
          paint
            ..shader = null
            ..style = PaintingStyle.fill
            ..color = fill.withValues(alpha: fill.a * alpha);
          canvas.drawPath(path, paint);
          if (stroke != null) {
            paint
              ..style = PaintingStyle.stroke
              ..strokeWidth = lineWidth
              ..color = stroke.withValues(alpha: stroke.a * alpha);
            canvas.drawPath(path, paint);
          }

        case GradientAreaCmd(:final points, :final baselineY, :final topColor, :final bottomColor, :final stroke, :final lineWidth):
          if (points.length < 2) break;
          var minY = baselineY;
          for (final p in points) {
            if (p.dy < minY) minY = p.dy;
          }
          final area = Path()..moveTo(points.first.dx, baselineY);
          for (final p in points) {
            area.lineTo(p.dx, p.dy);
          }
          area
            ..lineTo(points.last.dx, baselineY)
            ..close();
          paint
            ..style = PaintingStyle.fill
            ..shader = ui.Gradient.linear(
              Offset(0, minY),
              Offset(0, baselineY),
              [topColor, bottomColor],
            );
          canvas.drawPath(area, paint);
          if (stroke != null) {
            final line = Path()..moveTo(points.first.dx, points.first.dy);
            for (var i = 1; i < points.length; i++) {
              line.lineTo(points[i].dx, points[i].dy);
            }
            paint
              ..shader = null
              ..style = PaintingStyle.stroke
              ..strokeWidth = lineWidth
              ..color = stroke;
            canvas.drawPath(line, paint);
          }

        case CircleCmd(:final center, :final radius, :final fill, :final stroke, :final lineWidth, :final alpha):
          paint.shader = null;
          if (fill != null) {
            paint
              ..style = PaintingStyle.fill
              ..color = fill.withValues(alpha: fill.a * alpha);
            canvas.drawCircle(center, radius, paint);
          }
          if (stroke != null) {
            paint
              ..style = PaintingStyle.stroke
              ..strokeWidth = lineWidth
              ..color = stroke.withValues(alpha: stroke.a * alpha);
            canvas.drawCircle(center, radius, paint);
          }

        case TextCmd(:final position, :final text, :final color, :final font, :final align, :final baseline, :final alpha):
          final resolved = _resolveFont(font, color.withValues(alpha: color.a * alpha));
          final tp = TextPainter(
            text: TextSpan(text: text, style: resolved),
            textAlign: align,
            textDirection: ui.TextDirection.ltr,
          )..layout();
          final dx = switch (align) {
            TextAlign.center => position.dx - tp.width * 0.5,
            TextAlign.right => position.dx - tp.width,
            _ => position.dx,
          };
          final dy = switch (baseline) {
            TextVAlign.top => position.dy,
            TextVAlign.middle => position.dy - tp.height * 0.5,
            TextVAlign.bottom => position.dy - tp.height,
            TextVAlign.alphabetic => position.dy - tp.computeDistanceToActualBaseline(TextBaseline.alphabetic),
          };
          tp.paint(canvas, Offset(dx, dy));
      }
    }
    while (clipDepth > 0) {
      canvas.restore();
      clipDepth--;
    }
    canvas.restore();
  }

  TextStyle _resolveFont(FontToken token, Color color) => switch (token) {
        FontToken.mono11 => TextStyle(
            fontFamily: 'IBM Plex Mono',
            fontFamilyFallback: const ['monospace'],
            fontFeatures: const [ui.FontFeature.tabularFigures()],
            fontSize: 11,
            color: color,
          ),
        FontToken.mono10 => TextStyle(
            fontFamily: 'IBM Plex Mono',
            fontFamilyFallback: const ['monospace'],
            fontFeatures: const [ui.FontFeature.tabularFigures()],
            fontSize: 10,
            color: color,
          ),
        FontToken.sans11 => TextStyle(
            fontFamily: 'IBM Plex Sans',
            fontFamilyFallback: const ['sans-serif'],
            fontSize: 11,
            fontWeight: FontWeight.w500,
            color: color,
          ),
        FontToken.sans10 => TextStyle(
            fontFamily: 'IBM Plex Sans',
            fontFamilyFallback: const ['sans-serif'],
            fontSize: 10,
            fontWeight: FontWeight.w600,
            color: color,
          ),
      };

  void _drawPathWithDash(Canvas canvas, Path path, Paint paint, List<double>? dash) {
    if (dash == null || dash.isEmpty) {
      canvas.drawPath(path, paint);
      return;
    }
    final pattern = dash.length == 1 ? [dash[0], dash[0]] : dash;
    if (pattern.any((v) => !v.isFinite || v <= 0)) {
      canvas.drawPath(path, paint);
      return;
    }
    final dashed = Path();
    for (final metric in path.computeMetrics()) {
      var dist = 0.0;
      var draw = true;
      var idx = 0;
      while (dist < metric.length) {
        final seg = pattern[idx % pattern.length];
        final next = (dist + seg).clamp(0.0, metric.length);
        if (draw) dashed.addPath(metric.extractPath(dist, next), Offset.zero);
        dist = next;
        draw = !draw;
        idx++;
      }
    }
    canvas.drawPath(dashed, paint);
  }

  @override
  bool shouldRepaint(covariant ChartMaxxPainter oldDelegate) =>
      !identical(oldDelegate.commands, commands);
}

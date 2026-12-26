import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

/// Join the arena only until a second finger arrives. An ordinary drag,
/// tap or long press stays with the terminal, including its alternate buffer.
class TerminalPinch extends OneSequenceGestureRecognizer {
  TerminalPinch() : super(supportedDevices: const {PointerDeviceKind.touch});

  late VoidCallback onStart;
  late ValueChanged<double> onScale;
  final _positions = <int, Offset>{};
  double? _span;

  double get _distance =>
      (_positions.values.first - _positions.values.last).distance;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    super.addAllowedPointer(event);
    _positions[event.pointer] = event.position;
    if (_positions.length == 1) return;
    resolve(GestureDisposition.accepted);
    if (_positions.length == 2) {
      _span = _distance;
      onStart();
    } else {
      _span = null;
    }
  }

  @override
  void handleEvent(PointerEvent event) {
    if (event is PointerUpEvent || event is PointerCancelEvent) {
      resolvePointer(event.pointer, GestureDisposition.rejected);
      _remove(event.pointer);
    } else if (event is PointerMoveEvent) {
      _positions[event.pointer] = event.position;
      final span = _span;
      if (span != null && span > kTouchSlop) onScale(_distance / span);
    }
  }

  void _remove(int pointer) {
    _positions.remove(pointer);
    _span = null;
    stopTrackingPointer(pointer);
  }

  @override
  void rejectGesture(int pointer) {
    resolvePointer(pointer, GestureDisposition.rejected);
    _remove(pointer);
  }

  @override
  void didStopTrackingLastPointer(int pointer) {}

  @override
  String get debugDescription => 'terminal pinch';
}

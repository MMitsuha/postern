import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'hosts.dart';

class Vault {
  final FlutterSecureStorage storage;
  Vault([this.storage = const FlutterSecureStorage()]);
  static const _key = 'postern.hosts.v1';
  List<Host> hosts = [];
  Map<String, String> pins = {};

  Future<void> load() async {
    final text = await storage.read(key: _key);
    if (text == null) return;
    final doc = jsonDecode(text);
    final saved = [for (final data in doc['hosts']) Host.fromMap(data)];
    pins = Map<String, String>.from(doc['pins']);
    hosts = saved;
  }

  Future<void> save(List<Host> next, [Map<String, String>? trust]) async {
    final nextPins = trust ?? pins;
    await storage.write(
      key: _key,
      value: jsonEncode({
        'hosts': next.map((h) => h.toMap()).toList(),
        'pins': nextPins,
      }),
    );
    hosts = next;
    pins = nextPins;
  }
}

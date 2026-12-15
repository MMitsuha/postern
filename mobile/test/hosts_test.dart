import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:postern/hosts.dart';

void main() {
  test('a long hostname used as the default label round-trips', () {
    final address = List.filled(7, 'long-host-label').join('.');
    final host = Host.fromMap({'address': address, 'username': 'alice'});
    expect(Host.fromMap(host.toMap()).name, address);
  });
  test('validates endpoint and preserves distinct logins and SSH ports', () {
    final h = Host.fromMap({
      'username': 'alice',
      'address': '2001:db8::1',
      'port': 2222,
    });
    expect(h.endpoint, 'alice@[2001:db8::1]:2222');
    expect(Host.fromMap(h.toMap()).key, h.key);
    expect(
      () => Host.fromMap({...h.toMap(), 'port': 0}),
      throwsFormatException,
    );
    expect(
      () => Host.fromMap({...h.toMap(), 'address': 'bad host'}),
      throwsFormatException,
    );
  });

  test('opens desktop scrypt + GCM fixture; skips jumps and credentials', () {
    const fixture =
        '{"format":"postern-encrypted","version":1,"kdf":"scrypt","salt":"e26916c5359c25681d88059caa5a39da","iv":"79529bb78b885e8b02001efa","tag":"fefc0fff2ba178beaa8cb8b630a0e42c","data":"tL6AKtezEZlT8K83iVTh9YsKsTcDnb5JB9AJz5q12tjmPN8gHSC4Nv9FkoI7YFPd8HUQa2/vAeiz2gf8E8oAEkpPaWNDNQl3mG+KaGI+ottC1N6sEu2bNYtCr14arydFJvDqXpqiwM60RFfRzT+1z6E8NTjWJ4bi/lfEVJ6+JuxZ92tTp1aWQv8Y4Fc/GWpeu2QVKhajtqZuwOb6vchjg3LbdA59ERkpl0Xi0fCXAVQq3qBUuSAJzo6NltTfUFis/5zzVN4yXPOhCXJBAOojORA+vRRHWps/7lkvxxkqF3qR3UbjCAhV/vEmBSJWWZIWYQiwNXnB+KComgE5MjFlDE/6EKrbyz98dn9ng6Ep9FiNYKcxbx7rlaXfPCEqu4VbhpBtyMa79p5CIe8FYIX6hK725EtP7XhlYu2AV5RIC7PpER91xpBKU5saSsCQ7JY="}';
    final result = importBackup(fixture, 'postern-test-only');
    expect(result.skipped, 1);
    expect(result.hosts.single.endpoint, 'alice@example.com:2222');
    expect(
      jsonEncode(result.hosts.single.toMap()),
      isNot(contains('do-not-import')),
    );
    expect(() => importBackup(fixture, 'incorrect'), throwsFormatException);
  });
}

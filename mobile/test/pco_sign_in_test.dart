import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/pco_sign_in.dart';

String get state => List.filled(43, 'a').join();
String get challenge => List.filled(43, 'b').join();

Uri get authorization =>
    Uri.https('api.planningcenteronline.com', '/oauth/authorize', {
      'client_id': pcoClientId,
      'redirect_uri': pcoCallback,
      'response_type': 'code',
      'scope': 'services',
      'state': state,
      'code_challenge': challenge,
      'code_challenge_method': 'S256',
    });

Future<(int, String?)> callback(String callbackState, String code) async {
  final client = HttpClient();
  try {
    final uri = Uri.parse(pcoCallback)
        .replace(queryParameters: {'state': callbackState, 'code': code});
    final req = await client.getUrl(uri);
    req.followRedirects = false;
    final response = await req.close();
    await response.drain<void>();
    return (
      response.statusCode,
      response.headers.value(HttpHeaders.locationHeader),
    );
  } finally {
    client.close(force: true);
  }
}

void main() {
  test(
    'only a matching loopback callback is relayed; app URL carries no code',
    () async {
      final flow = PcoSignIn(
        openSession: (url) async {
          expect(url, authorization);
          expect((await callback('wrong', 'fake')).$1, 400);
          final result = await callback(state, 'synthetic-code');
          expect(result, (303, '$pcoCallbackScheme://complete'));
          expect((await callback(state, 'replayed')).$1, 400);
          return result.$2!;
        },
      );
      expect(await flow.authorize(authorization.toString()), {
        'code': 'synthetic-code',
        'state': state,
      });
      final reopened = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        3001,
      );
      await reopened.close();
    },
  );

  test('invalid URL and premature app callback are rejected', () async {
    var opened = 0;
    final flow = PcoSignIn(
      openSession: (_) async {
        opened++;
        return '$pcoCallbackScheme://complete';
      },
    );
    await expectLater(
      flow.authorize(authorization.replace(host: 'example.invalid').toString()),
      throwsException,
    );
    expect(opened, 0);
    await expectLater(
      flow.authorize(authorization.toString()),
      throwsException,
    );
    expect(opened, 1);
    final reopened = await HttpServer.bind(InternetAddress.loopbackIPv4, 3001);
    await reopened.close();
  });
}

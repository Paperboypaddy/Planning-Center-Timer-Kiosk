import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';

String get state => List.filled(43, 'a').join();
String get challenge => List.filled(43, 'b').join();

Uri get authorization =>
    Uri.https('api.planningcenteronline.com', '/oauth/authorize', {
      'client_id': pcoClientId,
      'redirect_uri': pcoCallback,
      'response_type': 'code',
      'scope': pcoConnectScope,
      'state': state,
      'nonce': List.filled(43, 'c').join(),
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
  // Keep tests that bind the fixed callback port in one suite. Flutter
  // can run separate test files in parallel.
  test('the app account address passes the shared sign-in check', () {
    final account = PcoAccount(
      post: (_, _) async => fail('Unexpected account request'),
    );
    return expectLater(
      account.signIn(PcoSignIn(openSession: (_) async => 'not completed')),
      throwsA(isA<ApiException>().having((e) => e.status, 'status', 400)),
    );
  });

  test('Spanish loopback feedback uses UTF-8 and keeps the redirect', () async {
    final flow = PcoSignIn(
      language: () => 'es',
      openSession: (_) async {
        final client = HttpClient();
        try {
          final request = await client.getUrl(Uri.parse(pcoCallback));
          final response = await request.close();
          expect(response.statusCode, 400);
          expect(
            await response.transform(utf8.decoder).join(),
            'La respuesta de inicio de sesión caducó o no es válida.',
          );
        } finally {
          client.close(force: true);
        }
        return (await callback(state, 'sample')).$2!;
      },
    );
    final result = await flow.authorize(
      authorization.toString(),
      scope: pcoConnectScope,
    );
    expect(result['code'], 'sample');
  });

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
      expect(
        await flow.authorize(authorization.toString(), scope: pcoConnectScope),
        {'code': 'synthetic-code', 'state': state},
      );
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
      flow.authorize(
        authorization.replace(host: 'example.invalid').toString(),
        scope: pcoConnectScope,
      ),
      throwsException,
    );
    expect(opened, 0);
    await expectLater(
      flow.authorize(authorization.toString(), scope: pcoConnectScope),
      throwsException,
    );
    expect(opened, 1);
    final reopened = await HttpServer.bind(InternetAddress.loopbackIPv4, 3001);
    await reopened.close();
  });

  group('address check', () {
    var opened = 0;
    final flow = PcoSignIn(
      openSession: (_) async {
        opened++;
        return '';
      },
    );
    Future<void> refused(
      Map<String, Object> changes, {
      String scope = pcoConnectScope,
      ({String binding, String kioskId})? proof,
    }) async {
      final params = <String, Object>{
        ...authorization.queryParameters,
        ...changes,
      }..removeWhere((_, value) => value == '');
      opened = 0;
      await expectLater(
        flow.authorize(
          authorization.replace(queryParameters: params).toString(),
          scope: scope,
          proof: proof,
        ),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 502)),
      );
      expect(opened, 0);
    }

    test('needs a nonce of the right form', () async {
      await refused({'nonce': ''});
      await refused({'nonce': 'short'});
      await refused({
        'nonce': ['c' * 43, 'c' * 43],
      });
    });
    test('needs exactly the scope of its purpose', () async {
      await refused({'scope': 'services'});
      await refused({'scope': 'openid'});
      await refused({'scope': 'openid services people'});
      await refused({}, scope: pcoIdentityScope);
    });
    test('takes no other parameter, state or challenge', () async {
      await refused({'prompt': 'none'});
      await refused({'state': 'short'});
      await refused({'code_challenge_method': 'plain'});
      await refused({'client_id': 'another-app'});
    });
    test('needs the state to name the pinned kiosk', () async {
      const kioskId = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=';
      final binding = 'd' * 43;
      final own = {
        'scope': pcoIdentityScope,
        'state': pcoChallenge('$binding.$kioskId'),
      };
      await refused(
        own,
        scope: pcoIdentityScope,
        proof: (binding: binding, kioskId: 'another-certificate'),
      );
      await refused(
        own,
        scope: pcoIdentityScope,
        proof: (binding: 'e' * 43, kioskId: kioskId),
      );
      await expectLater(
        flow.authorize(
          authorization
              .replace(
                queryParameters: {...authorization.queryParameters, ...own},
              )
              .toString(),
          scope: pcoIdentityScope,
          proof: (binding: binding, kioskId: kioskId),
        ),
        throwsException,
      );
      expect(opened, 1, reason: 'the right kiosk reaches the browser');
    });
  });

  test('the state uses SHA-256 as base64url without padding', () {
    // RFC 7636, appendix B.
    expect(
      pcoChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
}

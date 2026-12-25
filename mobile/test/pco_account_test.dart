import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:servicetimer/src/api.dart';
import 'package:servicetimer/src/models.dart';
import 'package:servicetimer/src/pco_account.dart';
import 'package:servicetimer/src/pco_sign_in.dart';

final now = DateTime.utc(2026, 12, 25);
int seconds(Duration offset) => now.add(offset).millisecondsSinceEpoch ~/ 1000;

String idToken(Json claims) =>
    [
          {'alg': 'RS256'},
          claims,
          'signature',
        ]
        .map((part) => base64Url.encode(utf8.encode(jsonEncode(part))))
        .map((part) => part.replaceAll('=', ''))
        .join('.');

Json claims([Json changes = const {}]) => {
  'iss': 'https://api.planningcenteronline.com',
  'aud': pcoClientId,
  'sub': '501',
  'name': 'Sám Example',
  'organization_id': 77,
  'organization_name': 'Example Church',
  'nonce': 'own nonce',
  'exp': seconds(const Duration(hours: 1)),
  ...changes,
};

/// Answers like the browser did, and keeps the address it was given.
class Browser extends PcoSignIn {
  late Uri url;
  late String scope;
  @override
  Future<Json> authorize(
    String rawUrl, {
    required String scope,
    ({String binding, String kioskId})? proof,
  }) async {
    url = Uri.parse(rawUrl);
    this.scope = scope;
    return {'code': 'synthetic-code', 'state': url.queryParameters['state']};
  }
}

void main() {
  PcoPerson? read(Object? token) =>
      readPcoIdentity(token, nonce: 'own nonce', now: now);

  test('a token for this app and this sign-in names the person', () {
    final person = read(idToken(claims()))!;
    expect(person.toJson(), {
      'id': '501',
      'name': 'Sám Example',
      'organizationId': '77',
      'organizationName': 'Example Church',
    });
    expect(PcoPerson.fromJson(person.toJson())!.toJson(), person.toJson());
    expect(PcoPerson.fromJson(const {}), isNull);
    expect(PcoPerson.fromJson(null), isNull);
    // A clock that is a little off does not matter.
    expect(
      read(idToken(claims({'exp': seconds(const Duration(minutes: -9))}))),
      isNotNull,
    );
  });

  for (final (name, changes) in <(String, Json)>[
    ('another issuer', {'iss': 'https://example.invalid'}),
    ('another app', {'aud': 'another-app'}),
    ('another sign-in', {'nonce': 'another nonce'}),
    ('no nonce', {'nonce': null}),
    ('the past', {'exp': seconds(const Duration(minutes: -11))}),
    ('no expiry', {'exp': null}),
    ('no person', {'sub': null}),
    ('no church', {'organization_id': null}),
    ('a malformed church', {'organization_id': '77; 78'}),
  ]) {
    test('a token from $name is refused', () {
      expect(read(idToken(claims(changes))), isNull);
    });
  }

  test('text that is not a token is refused', () {
    for (final value in [null, 7, '', 'a.b', 'a.*.c', 'a.${'b' * 9000}.c']) {
      expect(read(value), isNull);
    }
  });

  group('signing in to the app', () {
    late Browser browser;
    late List<(String, Map<String, String>)> posts;
    late Json changes;
    setUp(() {
      browser = Browser();
      posts = [];
      changes = {};
    });
    PcoAccount account({bool revokes = true}) => PcoAccount(
      post: (path, form) async {
        posts.add((path, form));
        if (path == 'revoke') {
          if (!revokes) throw const SocketException('Synthetic');
          return {};
        }
        return {
          'access_token': 'one-time-access',
          'refresh_token': 'one-time-refresh',
          'id_token': idToken(
            claims({
              'nonce': browser.url.queryParameters['nonce'],
              'exp': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600,
              ...changes,
            }),
          ),
        };
      },
    );

    test('uses its own state, nonce and PKCE, then revokes', () async {
      final person = await account().signIn(browser);
      expect(person.organizationName, 'Example Church');
      expect(browser.scope, pcoIdentityScope);
      final params = browser.url.queryParameters;
      expect(params['scope'], 'openid');
      expect({
        params['state'],
        params['nonce'],
        params['code_challenge'],
      }, hasLength(3));
      expect(posts.map((post) => post.$1), ['token', 'revoke']);
      final form = posts.first.$2;
      expect(form['code'], 'synthetic-code');
      expect(pcoChallenge(form['code_verifier']!), params['code_challenge']);
      expect(form.containsKey('client_secret'), isFalse);
      expect(posts.last.$2['token'], 'one-time-refresh');
      expect('${person.toJson()}', isNot(contains('one-time')));

      final first = params['state'];
      await account().signIn(browser);
      expect(browser.url.queryParameters['state'], isNot(first));
    });

    test('its address passes the check that every sign-in goes through', () {
      return expectLater(
        account().signIn(
          PcoSignIn(openSession: (url) async => 'not completed'),
        ),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 400)),
      );
    });

    test('a token for another sign-in is refused and still revoked', () async {
      changes = {'nonce': 'another nonce'};
      await expectLater(
        account().signIn(browser),
        throwsA(isA<ApiException>()),
      );
      expect(posts.last.$1, 'revoke');
    });

    test('a failed revoke does not fail the sign-in', () async {
      expect((await account(revokes: false).signIn(browser)).id, '501');
    });
  });
}

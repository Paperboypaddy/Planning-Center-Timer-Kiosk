import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'api.dart';
import 'models.dart';
import 'pco_sign_in.dart';

/// The person signed in to this app. Only for display: every kiosk checks for
/// itself who signs in to it.
class PcoPerson {
  const PcoPerson({
    required this.id,
    required this.name,
    required this.organizationId,
    this.organizationName,
  });
  final String id, name, organizationId;
  final String? organizationName;

  /// Returns null when the saved record is not a complete person.
  static PcoPerson? fromJson(Json? data) => switch (data) {
    {
      'id': final String id,
      'name': final String name,
      'organizationId': final String organizationId,
    } =>
      PcoPerson(
        id: id,
        name: name,
        organizationId: organizationId,
        organizationName: data['organizationName'] as String?,
      ),
    _ => null,
  };
  Json toJson() => {
    'id': id,
    'name': name,
    'organizationId': organizationId,
    if (organizationName != null) 'organizationName': organizationName,
  };
}

/// Reads who signed in from an ID token. The token comes straight from Planning
/// Center's token endpoint over HTTPS, so its signature needs no separate check
/// (OpenID Connect Core 3.1.3.7). Returns null unless the token was made for
/// this app and this sign-in. Follows server/identity.js.
PcoPerson? readPcoIdentity(
  Object? token, {
  required String nonce,
  required DateTime now,
}) {
  if (token is! String || token.length > 8192) return null;
  final parts = token.split('.');
  if (parts.length != 3) return null;
  final Object? claims;
  try {
    claims = jsonDecode(
      utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))),
    );
  } on FormatException {
    return null;
  }
  if (claims is! Map ||
      claims['iss'] != 'https://api.planningcenteronline.com' ||
      claims['aud'] != pcoClientId ||
      claims['nonce'] != nonce) {
    return null;
  }
  final expires = claims['exp'];
  // Ten minutes of slack for a phone whose clock is off.
  if (expires is! num ||
      expires * 1000 <= now.millisecondsSinceEpoch - 600000) {
    return null;
  }
  final number = RegExp(r'^\d{1,20}$');
  final id = '${claims['sub'] ?? ''}',
      organizationId = '${claims['organization_id'] ?? ''}';
  if (!number.hasMatch(id) || !number.hasMatch(organizationId)) return null;
  String text(Object? value, int limit) => value is String
      ? String.fromCharCodes(value.trim().runes.take(limit))
      : '';
  final name = text(claims['name'], 80);
  final organization = text(claims['organization_name'], 120);
  return PcoPerson(
    id: id,
    name: name.isEmpty ? 'Planning Center user' : name,
    organizationId: organizationId,
    organizationName: organization.isEmpty ? null : organization,
  );
}

/// Sends a form to `https://api.planningcenteronline.com/oauth/<path>`.
typedef PcoPost = Future<Json> Function(String path, Map<String, String> form);

/// Signs a person in to the app itself. The tokens stay in memory and are
/// revoked as soon as the person is known.
class PcoAccount {
  PcoAccount({PcoPost? post}) : _post = post ?? _https;
  final PcoPost _post;

  static String _random() {
    final random = Random.secure();
    return base64Url
        .encode(List.generate(32, (_) => random.nextInt(256)))
        .replaceAll('=', '');
  }

  Future<PcoPerson> signIn(PcoSignIn browser) async {
    final verifier = _random(), nonce = _random();
    final callback = await browser.authorize(
      Uri.https('api.planningcenteronline.com', '/oauth/authorize', {
        'client_id': pcoClientId,
        'redirect_uri': pcoCallback,
        'response_type': 'code',
        'scope': pcoIdentityScope,
        'state': _random(),
        'nonce': nonce,
        'code_challenge': pcoChallenge(verifier),
        'code_challenge_method': 'S256',
      }).toString(),
      scope: pcoIdentityScope,
    );
    final Json tokens;
    try {
      tokens = await _post('token', {
        'client_id': pcoClientId,
        'grant_type': 'authorization_code',
        'redirect_uri': pcoCallback,
        'code': callback['code'] as String,
        'code_verifier': verifier,
      });
    } catch (_) {
      throw const ApiException(
        502,
        'Planning Center could not complete the sign-in. Check your internet connection and try again.',
      );
    }
    final token = tokens['refresh_token'] ?? tokens['access_token'];
    if (token is String && token.isNotEmpty) {
      try {
        await _post('revoke', {'client_id': pcoClientId, 'token': token});
      } catch (_) {
        // Nothing keeps the token, and it expires by itself.
      }
    }
    final person = readPcoIdentity(
      tokens['id_token'],
      nonce: nonce,
      now: DateTime.now(),
    );
    if (person == null) {
      throw const ApiException(
        502,
        'Planning Center did not say who signed in. Try again.',
      );
    }
    return person;
  }

  static Future<Json> _https(String path, Map<String, String> form) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
    try {
      return await (() async {
        final request = await client.postUrl(
          Uri.https('api.planningcenteronline.com', '/oauth/$path'),
        );
        request.followRedirects = false;
        request.headers
          ..contentType = ContentType('application', 'x-www-form-urlencoded')
          ..set(HttpHeaders.acceptHeader, 'application/json');
        request.write(Uri(queryParameters: form).query);
        final response = await request.close();
        final text = await utf8.decoder.bind(response).join();
        if (response.statusCode != HttpStatus.ok) {
          throw HttpException('Planning Center: ${response.statusCode}');
        }
        // Revoking answers with an empty body.
        return text.trim().isEmpty
            ? <String, dynamic>{}
            : Map<String, dynamic>.from(jsonDecode(text) as Map);
      })().timeout(const Duration(seconds: 20));
    } finally {
      client.close(force: true);
    }
  }
}

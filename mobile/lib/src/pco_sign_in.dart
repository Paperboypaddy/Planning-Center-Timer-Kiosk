import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';

import '../ui/localization.dart';
import 'api.dart';
import 'models.dart';

const pcoClientId =
    'fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079';
const pcoCallback = 'http://127.0.0.1:3001/api/pco/oauth/callback';
const pcoCallbackScheme = 'com.paperboypaddy.servicetimer.oauth';

/// Connecting a kiosk lets it read services. Signing in to a kiosk or to this
/// app only says who the person is.
const pcoConnectScope = 'openid services';
const pcoIdentityScope = 'openid';

/// SHA-256 as base64url text without padding, as PKCE uses it.
String pcoChallenge(String text) => base64Url
    .encode(sha256.convert(utf8.encode(text)).bytes)
    .replaceAll('=', '');

typedef OpenAuthenticationSession = Future<String> Function(Uri url);

/// Opens Planning Center in the browser and returns the one-time code. For a
/// kiosk the phone only relays that code. PKCE and the token exchange belong to
/// the kiosk, and the browser callback never contains a token or verifier.
class PcoSignIn {
  PcoSignIn({OpenAuthenticationSession? openSession, this._language})
    : _openSession = openSession ?? _nativeSession;

  final String Function()? _language;

  final OpenAuthenticationSession _openSession;
  static final _token = RegExp(r'^[A-Za-z0-9_-]{43}$');

  static Future<String> _nativeSession(Uri url) => FlutterWebAuth2.authenticate(
    url: url.toString(),
    callbackUrlScheme: pcoCallbackScheme,
  );

  /// Refuses any address that is not a Planning Center sign-in for exactly
  /// [scope]. [proof] holds the `binding` that a kiosk sent with its address and
  /// `kioskId`, the certificate this phone pinned for that kiosk. Together they
  /// must produce the address's state. If not, another device is passing on the
  /// sign-in of some other kiosk.
  Future<Json> authorize(
    String rawUrl, {
    required String scope,
    ({String binding, String kioskId})? proof,
  }) async {
    final url = Uri.tryParse(rawUrl);
    if (url == null ||
        url.scheme != 'https' ||
        url.host != 'api.planningcenteronline.com' ||
        url.port != 443 ||
        url.path != '/oauth/authorize' ||
        url.userInfo.isNotEmpty ||
        url.hasFragment) {
      throw const ApiException(502, 'Invalid Planning Center sign-in URL.');
    }
    final params = url.queryParametersAll;
    final expected = {
      'client_id': pcoClientId,
      'redirect_uri': pcoCallback,
      'response_type': 'code',
      'scope': scope,
      'code_challenge_method': 'S256',
    };
    if (expected.entries.any(
          (e) => params[e.key]?.length != 1 || params[e.key]!.single != e.value,
        ) ||
        params.length != expected.length + 3 ||
        ['state', 'nonce', 'code_challenge'].any(
          (key) =>
              params[key]?.length != 1 || !_token.hasMatch(params[key]!.single),
        )) {
      throw const ApiException(
        502,
        'Invalid Planning Center sign-in parameters.',
      );
    }
    final state = params['state']!.single;
    if (proof != null &&
        state != pcoChallenge('${proof.binding}.${proof.kioskId}')) {
      throw const ApiException(
        502,
        'This sign-in belongs to another kiosk, so it was stopped. Scan the code on the kiosk screen and try again.',
      );
    }

    final HttpServer listener;
    try {
      listener = await HttpServer.bind(InternetAddress.loopbackIPv4, 3001);
    } on SocketException {
      throw const ApiException(
        409,
        'The phone sign-in port is busy. Close another sign-in and try again.',
      );
    }
    listener.autoCompress = false;
    Json? result;
    var denied = false;
    final finishUrl = '$pcoCallbackScheme://complete';
    final subscription = listener.listen((request) async {
      final response = request.response;
      response.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
      response.headers.set('Referrer-Policy', 'no-referrer');
      try {
        final callback = request.uri.queryParametersAll;
        final code = callback['code'];
        final error = callback['error'];
        if (request.method != 'GET' ||
            request.uri.path != '/api/pco/oauth/callback' ||
            callback['state']?.length != 1 ||
            callback['state']!.single != state ||
            result != null ||
            denied ||
            ((code?.length != 1 ||
                    code!.single.isEmpty ||
                    code.single.length > 2048) &&
                error?.length != 1)) {
          response.statusCode = HttpStatus.badRequest;
          response.headers.contentType = ContentType.text;
          final strings = ServiceTimerStrings(_language?.call() ?? 'en');
          response.write(strings.tr('Invalid or expired sign-in callback.'));
          return;
        }
        if (error != null) {
          denied = true;
        } else {
          result = {'code': code!.single, 'state': state};
        }
        // The browser only needs a completion signal. The authorization
        // code stays in this process and travels to the pinned TV via HTTPS.
        response.statusCode = HttpStatus.seeOther;
        response.headers.set(HttpHeaders.locationHeader, finishUrl);
      } finally {
        await response.close();
      }
    });
    try {
      final completion = await _openSession(url)
          .timeout(const Duration(minutes: 10));
      if (completion != finishUrl || result == null || denied) {
        throw const ApiException(
          400,
          'Planning Center sign-in was not completed. Try again.',
        );
      }
      return result!;
    } on ApiException {
      rethrow;
    } catch (error) {
      throw ApiException(
        400,
        error is PlatformException && error.code == 'CANCELED'
            ? 'Planning Center sign-in was canceled. Sign in when you are ready.'
            : 'Planning Center sign-in was interrupted. Try again.',
      );
    } finally {
      await subscription.cancel();
      await listener.close(force: true);
    }
  }
}

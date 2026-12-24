import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';

import 'api.dart';
import 'models.dart';

const pcoClientId =
    'fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079';
const pcoCallback = 'http://127.0.0.1:3001/api/pco/oauth/callback';
const pcoCallbackScheme = 'com.paperboypaddy.servicetimer.oauth';

typedef OpenAuthenticationSession = Future<String> Function(Uri url);

/// The phone only relays the authorization code to its authenticated TV.
/// PKCE and token exchange belong to the TV, and the browser callback never
/// contains a refresh token, verifier or client secret.
class PcoSignIn {
  PcoSignIn({OpenAuthenticationSession? openSession})
    : _openSession = openSession ?? _nativeSession;

  final OpenAuthenticationSession _openSession;

  static Future<String> _nativeSession(Uri url) => FlutterWebAuth2.authenticate(
    url: url.toString(),
    callbackUrlScheme: pcoCallbackScheme,
  );

  Future<Json> authorize(String rawUrl) async {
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
    const expected = {
      'client_id': pcoClientId,
      'redirect_uri': pcoCallback,
      'response_type': 'code',
      'scope': 'services',
      'code_challenge_method': 'S256',
    };
    if (expected.entries.any(
          (e) => params[e.key]?.length != 1 || params[e.key]!.single != e.value,
        ) ||
        params.length != expected.length + 2 ||
        params['state']?.length != 1 ||
        params['code_challenge']?.length != 1) {
      throw const ApiException(
        502,
        'Invalid Planning Center sign-in parameters.',
      );
    }
    final state = params['state']!.single;
    final challenge = params['code_challenge']!.single;
    final tokenPattern = RegExp(r'^[A-Za-z0-9_-]{43}$');
    if (!tokenPattern.hasMatch(state) || !tokenPattern.hasMatch(challenge)) {
      throw const ApiException(
        502,
        'Invalid Planning Center sign-in parameters.',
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
          response.write('Invalid or expired sign-in callback.');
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

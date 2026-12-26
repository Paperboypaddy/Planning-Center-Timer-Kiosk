part 'spanish.dart';

class ServiceTimerStrings {
  const ServiceTimerStrings(this.language);
  final String language;

  static String preferred(Iterable<String> languages) =>
      languages.where(const {'en', 'es', 'ko'}.contains).firstOrNull ?? 'en';

  // Let the kiosk's own plan titles, room names, and unrecognized API detail
  // pass through verbatim. Only UI copy and known server messages are mapped.
  String tr(String text) {
    final catalog = switch (language) {
      'es' => _spanish,
      'ko' => _korean,
      _ => null,
    };
    if (catalog == null) return text;
    final translated = catalog[text];
    if (translated != null) return translated;
    final status = RegExp(r'^Request failed \((\d{3})\)\.$').firstMatch(text);
    if (status != null) {
      return language == 'es'
          ? 'Falló la solicitud (${status[1]}).'
          : '요청에 실패했습니다 (${status[1]}).';
    }
    if (language == 'es') {
      if (text.startsWith('Planning Center API unreachable: ')) {
        return 'No se pudo conectar con la API de Planning Center.';
      }
      final http = RegExp(r'^Planning Center API error \(HTTP (\d{3})\)$')
          .firstMatch(text);
      if (http != null) {
        return 'Error de la API de Planning Center (HTTP ${http[1]})';
      }
    }
    return text;
  }

  // Substitute once so a name containing braces is always rendered literally.
  String phrase(String key, Map<String, Object?> values) => tr(key)
      .replaceAllMapped(
        RegExp(r'\{(\w+)\}'),
        (match) => values[match[1]].toString(),
      );
}

const _korean = <String, String>{
  'Unlock Service Timer': '서비스 타이머 잠금 해제',
  'Invalid or expired sign-in callback.': '로그인 응답이 잘못되었거나 만료되었습니다.',
  'The kiosk could not join this network. Check the name and password.':
      '키오스크가 이 네트워크에 연결하지 못했습니다. 이름과 비밀번호를 확인하세요.',
  'Could not verify the kiosk identity from this QR code.':
      '이 QR 코드로 키오스크를 확인하지 못했습니다.',
  'Set up a kiosk without a screen': '화면이 없는 키오스크 설정',
  'Turn the kiosk on, stand next to it and keep Bluetooth on. A new kiosk is ready for 15 minutes after it starts.':
      '키오스크를 켜고 옆에 서서 Bluetooth를 켜 두세요. 새 키오스크는 시작 후 15분 동안 설정할 수 있습니다.',
  'Choose your kiosk': '키오스크를 선택하세요',
  'Setup Wi-Fi': '설정용 Wi-Fi',
  'Bluetooth': 'Bluetooth',
  'Without Bluetooth, join the open Wi-Fi “Service Timer” of the kiosk on this phone, then search again. Or connect the kiosk with an Ethernet cable.': 'Bluetooth를 쓸 수 없으면 이 휴대폰을 키오스크의 공개 Wi-Fi “Service Timer”에 연결한 다음 다시 검색하세요. 또는 키오스크를 이더넷 케이블로 연결하세요.',
  'Continue only if this kiosk is yours and it is next to you.':
      '이 키오스크가 본인의 것이고 바로 옆에 있을 때만 계속하세요.',
  'Continue': '계속',
  'The kiosk is connected': '키오스크가 연결되었습니다',
  'Setup continues over Bluetooth. To control the kiosk later, connect this phone to the same network.':
      '설정은 Bluetooth로 계속됩니다. 나중에 키오스크를 제어하려면 이 휴대폰을 같은 네트워크에 연결하세요.',
  'Choose Wi-Fi for the kiosk': '키오스크의 Wi-Fi 선택',
  'These are the networks that the kiosk sees.': '키오스크에서 보이는 네트워크입니다.',
  'These are the networks that the kiosk saw before it opened its setup Wi-Fi.':
      '키오스크가 설정용 Wi-Fi를 열기 전에 찾은 네트워크입니다.',
  'The kiosk already has a network.': '키오스크가 이미 네트워크에 연결되어 있습니다.',
  'Keep this network': '이 네트워크 유지',
  'The kiosk found no Wi-Fi networks.': '키오스크가 Wi-Fi 네트워크를 찾지 못했습니다.',
  'Strong signal': '신호 강함',
  'Fair signal': '신호 보통',
  'Weak signal': '신호 약함',
  'Password needed': '비밀번호 필요',
  'Open network': '공개 네트워크',
  'Another network': '다른 네트워크',
  'Wi-Fi password': 'Wi-Fi 비밀번호',
  'The kiosk uses this password to join. This phone does not keep it.':
      '키오스크가 이 비밀번호로 연결합니다. 이 휴대폰에는 저장되지 않습니다.',
  'The setup Wi-Fi of the kiosk closes when it joins. This phone does not keep the password.':
      '키오스크가 연결을 시작하면 설정용 Wi-Fi가 닫힙니다. 비밀번호는 이 휴대폰에 저장되지 않습니다.',
  'The kiosk closed its setup Wi-Fi and is joining this network now.':
      '키오스크가 설정용 Wi-Fi를 닫고 이 네트워크에 연결하고 있습니다.',
  'Open the Wi-Fi settings of this phone and join the same network.':
      '이 휴대폰의 Wi-Fi 설정을 열고 같은 네트워크에 연결하세요.',
  'Come back here. The app finds the kiosk by itself.':
      '여기로 돌아오세요. 앱이 키오스크를 자동으로 찾습니다.',
  'If the kiosk cannot join, its setup Wi-Fi returns after about a minute. Join that again to see why and to choose another network.': '키오스크가 연결하지 못하면 약 1분 후 설정용 Wi-Fi가 다시 나타납니다. 다시 연결하면 이유를 확인하고 다른 네트워크를 선택할 수 있습니다.',
  'Looking for the kiosk…': '키오스크를 찾는 중…',
  'This kiosk does not answer': '키오스크가 응답하지 않습니다',
  'Check that the kiosk is on and that this phone uses the same network. If the kiosk lost its Wi-Fi, choose a new one here.': '키오스크가 켜져 있고 이 휴대폰이 같은 네트워크를 사용하는지 확인하세요. 키오스크의 Wi-Fi 연결이 끊어졌다면 여기에서 새 네트워크를 선택하세요.',
  'Scan the code on its screen': '화면의 코드 스캔',
  'Without a network, the kiosk shows a code.': '네트워크가 없으면 키오스크에 코드가 표시됩니다.',
  'Find it nearby': '주변에서 찾기',
  'For a kiosk without a screen. Stand next to it.':
      '화면이 없는 키오스크용입니다. 키오스크 옆에 서세요.',
  'Look for it on this network.': '이 네트워크에서 키오스크를 찾습니다.',
  'Offline · Tap for help': '오프라인 · 탭하여 도움말 보기',
  'Use a kiosk administrator account. Planning Center accounts do not work until the kiosk has a network.':
      '키오스크 관리자 계정을 사용하세요. 키오스크가 네트워크에 연결될 때까지 Planning Center 계정은 사용할 수 없습니다.',
  'This code joins the setup Wi-Fi of the kiosk. Scan it with the camera app of this phone, then scan the second code here.': '이 코드는 키오스크의 설정용 Wi-Fi에 연결하는 코드입니다. 휴대폰의 카메라 앱으로 스캔한 다음 두 번째 코드를 여기에서 스캔하세요.',
  'Bluetooth is off. Turn it on and try again. You can also connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.': 'Bluetooth가 꺼져 있습니다. 켠 다음 다시 시도하세요. 키오스크를 이더넷 케이블로 연결하거나 키오스크의 설정용 Wi-Fi를 사용할 수도 있습니다.',
  'Service Timer may not use Bluetooth. Allow it in the phone settings and try again. You can also connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.': 'Service Timer에 Bluetooth 권한이 없습니다. 휴대폰 설정에서 허용한 다음 다시 시도하세요. 키오스크를 이더넷 케이블로 연결하거나 키오스크의 설정용 Wi-Fi를 사용할 수도 있습니다.',
  'This Android version finds Bluetooth devices only while Location is on. Turn on Location and try again.':
      '이 Android 버전은 위치가 켜져 있어야 Bluetooth 기기를 찾을 수 있습니다. 위치를 켠 다음 다시 시도하세요.',
  'This phone cannot use Bluetooth. Connect the kiosk with an Ethernet cable, or use its own setup Wi-Fi.': '이 휴대폰은 Bluetooth를 사용할 수 없습니다. 키오스크를 이더넷 케이블로 연결하거나 키오스크의 설정용 Wi-Fi를 사용하세요.',
  'The Bluetooth connection was lost. Stay next to the kiosk and try again.':
      'Bluetooth 연결이 끊겼습니다. 키오스크 옆에서 다시 시도하세요.',
  'The kiosk was not found over Bluetooth. Stand next to it, scan the newest code on its screen and try again.':
      'Bluetooth로 키오스크를 찾지 못했습니다. 키오스크 옆에 서서 화면의 최신 코드를 다시 스캔하세요.',
  'This kiosk needs its code now. If it has a screen, scan the code on it. If not, turn the kiosk off and on, and try again within 15 minutes.': '이 키오스크는 이제 코드가 필요합니다. 화면이 있으면 화면의 코드를 스캔하세요. 없으면 키오스크를 껐다가 켜고 15분 안에 다시 시도하세요.',
  'This kiosk already has an administrator, and this phone has not used it before. Connect the kiosk with an Ethernet cable, or connect a screen and scan its code.': '이 키오스크에는 이미 관리자가 있으며 이 휴대폰에서 사용한 적이 없습니다. 키오스크를 이더넷 케이블로 연결하거나 화면을 연결하고 코드를 스캔하세요.',
  'The kiosk has no address on its network yet. Try again in a moment.':
      '키오스크가 아직 네트워크 주소를 받지 못했습니다. 잠시 후 다시 시도하세요.',
  'No pairing is needed. If this phone asks to pair with the kiosk, tap Cancel.':
      '페어링은 필요하지 않습니다. 휴대폰이 키오스크와 페어링할지 물으면 취소를 누르세요.',
  'This code is too old. Go back and scan the newest code on the kiosk screen.':
      '코드가 만료되었습니다. 뒤로 가서 키오스크 화면의 최신 코드를 스캔하세요.',
  'The setup Wi-Fi of the kiosk closed for a moment. Join it again on this phone, then try again.':
      '키오스크의 설정용 Wi-Fi가 잠시 닫혔습니다. 이 휴대폰을 다시 연결한 다음 다시 시도하세요.',
  'The time to set up this kiosk without a code is over. Turn the kiosk off and on, then start again.':
      '코드 없이 설정할 수 있는 시간이 지났습니다. 키오스크를 껐다가 켠 다음 다시 시작하세요.',
  'Scan the QR on the kiosk screen to create the administrator.':
      '관리자 계정을 만들려면 키오스크 화면의 QR 코드를 스캔하세요.',
  'Connect kiosk to Wi-Fi': '키오스크를 Wi-Fi에 연결',
  'Wi-Fi name': 'Wi-Fi 이름',
  'Wi-Fi password (optional)': 'Wi-Fi 비밀번호(선택 사항)',
  'Countdown mode': '카운트다운 모드',
  'Full item length': '항목 전체 시간',
  'End item on time': '항목 종료 시간 준수',
  'Automatic schedule': '자동 일정',
  'Give each item its full planned duration.': '각 항목의 계획된 전체 시간을 사용합니다.',
  'Advance items manually. Planned deadlines stay fixed even when you start late or pause.':
      '항목을 수동으로 진행합니다. 시작 지연이나 일시정지에도 계획된 종료 시간을 유지합니다.',
  'Scan QR code': 'QR 코드 스캔',
  'Start rehearsal': '리허설 시작',
  'Rehearsal': '리허설',
  'Scan pairing QR': '페어링 QR 스캔',
  'viewer': '보기 전용',
  'operator': '운영자',
  'admin': '관리자',
  'No access': '접근 불가',
  'You': '나',
  'New people': '새로 로그인하는 사람',
  'Planning Center people': 'Planning Center 사용자',
  "Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once.": '키오스크가 속한 교회의 누구나 Planning Center로 로그인할 수 있습니다. 처음 로그인하면 여기에 표시됩니다. 변경 사항은 바로 적용됩니다.',
  'No scheduled start available.': '예약 시작 시간이 없습니다.',
  'Loaded plan matches Planning Center.': '불러온 순서가 Planning Center와 일치합니다.',
  'Planning Center plan has changed.': 'Planning Center 순서가 변경되었습니다.',
  'Plan freshness': '순서 최신 상태',
  'Scheduled start': '예약 시작',
  'Service plan': '예배 순서',
  'TV connection': 'TV 연결',
  'Kiosk connection': '키오스크 연결',
  'Watch companion': '워치 연동',
  'Live lock-screen countdown': '실시간 잠금 화면 카운트다운',
  'minutes before start': '분 전',
  'Cancel reminder': '알림 취소',
  'Restore defaults': '기본값 복원',
  'Remove account': '계정 삭제',
  'Add operator': '운영자 추가',
  'Primary administrator': '기본 관리자',
  'Finish': '종료',
  'Variance': '시간 차이',
  'Planned': '계획',
  'Actual': '실제',
  'No service history yet.': '예배 기록이 없습니다.',
  'No operator activity yet.': '운영자 활동 기록이 없습니다.',
  'Clear cue': '안내 지우기',
  'Send cue': '안내 보내기',
  'Message to the TV': 'TV에 표시할 메시지',
  'Stage cue': '무대 안내',
  'Automatic cues': '자동 큐',
  'Cues on': '큐 켜짐',
  'Cues off': '큐 꺼짐',
  'No cues configured': '설정된 큐 없음',
  'ProPresenter cues': 'ProPresenter 큐',
  'ProPresenter connection': 'ProPresenter 연결',
  'Set up connection': '연결 설정',
  'Remove connection': '연결 삭제',
  'Use the address and port in ProPresenter network settings. Cues travel unencrypted on the local network.':
      'ProPresenter 네트워크 설정에 표시된 주소와 포트를 사용하세요. 큐는 로컬 네트워크에서 암호화 없이 전송됩니다.',
  'Private IPv4 address': '사설 IPv4 주소',
  'Port': '포트',
  'Enter a private IPv4 address and port 1–65535.':
      '사설 IPv4 주소와 1–65535 범위의 포트를 입력하세요.',
  'Add cue': '큐 추가',
  'Edit cue': '큐 편집',
  'Remove cue': '큐 삭제',
  'Remove cue?': '큐를 삭제할까요?',
  'No saved cues.': '저장된 큐가 없습니다.',
  'Unmatched item': '일치하는 항목 없음',
  'Service item': '예배 항목',
  'When': '시점',
  'Item starts': '항목 시작',
  'Time remaining': '남은 시간',
  'Seconds left': '남은 시간(초)',
  'Item goes overtime': '항목 시간 초과',
  'Hold starts': '긴급 중지 시작',
  'Hold ends': '긴급 중지 해제',
  'Action': '동작',
  'Run macro': '매크로 실행',
  'Macro ID': '매크로 ID',
  'Start timer': '타이머 시작',
  'Stop timer': '타이머 중지',
  'Timer ID': '타이머 ID',
  'Show stage message': '무대 메시지 표시',
  'Stage message': '무대 메시지',
  'Clear stage message': '무대 메시지 지우기',
  'Choose a service item.': '예배 항목을 선택하세요.',
  'Enter 1–86400 seconds.': '1–86400초를 입력하세요.',
  'Enter 1–180 characters.': '1–180자를 입력하세요.',
  'Use 1–80 letters, numbers, hyphens or underscores.':
      '영문자, 숫자, 하이픈 또는 밑줄을 1–80자 사용하세요.',
  'Saving changes turns off automatic cues.': '변경 사항을 저장하면 자동 큐가 꺼집니다.',
  'Refresh': '새로 고침',
  'Refresh and try again.': '새로 고친 후 다시 시도하세요.',
  'Cues changed. Refresh to see the latest settings.':
      '큐가 변경되었습니다. 최신 설정을 보려면 새로 고치세요.',
  'Cues or service changed. Refresh and try again.':
      '큐 또는 예배가 변경되었습니다. 새로 고친 후 다시 시도하세요.',
  'Save a connection and a matching cue first.': '연결 및 일치하는 큐를 먼저 저장하세요.',
  'Save the connection and cue first.': '연결 및 큐를 먼저 저장하세요.',
  'Release emergency hold first.': '먼저 긴급 중지를 해제하세요.',
  'Send now': '지금 보내기',
  'Send to ProPresenter now?': '지금 ProPresenter로 보낼까요?',
  'This runs the cue once, even when automatic cues are off.':
      '자동 큐가 꺼져 있어도 큐가 한 번 실행됩니다.',
  'Could not send the cue to ProPresenter.': '큐를 ProPresenter로 보내지 못했습니다.',
  'Test cue sent.': '테스트 큐를 보냈습니다.',
  'Recent cues': '최근 큐',
  'Next cue': '다음 큐',
  'Sent': '전송됨',
  'Missed': '시간 초과로 건너뜀',
  'Failed': '실패',
  'Undo': '실행 취소',
  'Set countdown': '카운트다운 설정',
  'Exact countdown duration': '정확한 카운트다운 시간',
  'Set duration': '시간 설정',
  'Release emergency hold?': '긴급 중지를 해제할까요?',
  'Release emergency hold': '긴급 중지 해제',
  'Emergency hold • Stand by': '긴급 중지 • 대기',
  'Emergency hold': '긴급 중지',
  'Campus or group': '캠퍼스 또는 그룹',
  'Custom name': '사용자 지정 이름',
  'Check for plan changes': '순서 변경 확인',
  'Pair at least one kiosk to monitor it here.': '모니터링하려면 먼저 키오스크를 연결하세요.',
  'All groups': '모든 그룹',
  'kiosks online': '키오스크 온라인',
  'Production controls': '진행 조작',
  'Production tools': '진행 도구',
  'Export diagnostics': '진단 정보 내보내기',
  'Keyboard shortcuts': '키보드 단축키',
  'Watch and lock screen': '워치 및 잠금 화면',
  'Control layout': '조작 화면 구성',
  'One controller at a time': '한 번에 한 기기만 조작',
  'Operators must take control before running the timer.':
      '진행자는 타이머를 실행하기 전에 제어권을 가져와야 합니다.',
  'Control available': '제어권 가져오기 가능',
  'In control': '제어 중',
  'You have control': '이 기기에서 제어 중',
  'Take control': '제어권 가져오기',
  'Release control': '제어권 반납',
  'Release another controller?': '다른 기기의 제어권을 해제할까요?',
  'Timer control changed. Refresh and try again.':
      '타이머 제어권이 변경되었습니다. 새로 고친 후 다시 시도하세요.',
  'Take control of the timer before making this change.':
      '이 변경을 하려면 먼저 타이머 제어권을 가져오세요.',
  'Playback will remain paused until you start it.':
      '직접 시작할 때까지 타이머는 일시 정지 상태로 유지됩니다.',
  'Service reminders': '예배 알림',
  'Show pairing QR': '페어링 QR 표시',
  'Operator accounts': '운영자 계정',
  'Operator activity': '운영자 활동',
  'Service history': '예배 기록',
  'Pre-service checklist': '예배 전 점검 목록',
  'Multi-kiosk dashboard': '멀티 키오스크 대시보드',
  'Practice pairing': '페어링 연습',
  'Practice TV': '연습용 TV',
  'This phone': '이 휴대폰',
  'Select the practice kiosk to compare symbols with a simulated TV.':
      '연습용 키오스크를 선택하고 모의 TV의 기호를 비교해 보세요.',
  'Compare the practice TV with your phone. Confirm only if all five symbols match in order.':
      '연습용 TV와 휴대폰의 기호를 비교하세요. 다섯 기호의 순서가 모두 일치할 때만 확인하세요.',
  'Use the sample account to practice. Your own credentials stay private.':
      '예시 계정으로 연습하세요. 개인 로그인 정보는 필요하지 않습니다.',
  'Create demo account': '데모 계정 만들기',
  'Sign in to demo': '데모 로그인',
  'Service unavailable.': '예배를 사용할 수 없습니다.',
  'The timer changed. Review the current item and try again.':
      '타이머가 변경되었습니다. 현재 항목을 확인하고 다시 시도하세요.',
  'Invalid item.': '잘못된 항목입니다.',
  'Invalid adjustment.': '시간 조정 값이 잘못되었습니다.',
  'Unsupported demo action.': '데모에서 지원하지 않는 작업입니다.',
  'Demo kiosk unavailable.': '데모 키오스크를 사용할 수 없습니다.',
  'Sign in to the demo kiosk.': '데모 키오스크에 로그인하세요.',
  'Unsupported demo request.': '데모에서 지원하지 않는 요청입니다.',
  'Connecting to kiosk': '키오스크에 연결 중',
  'Switch kiosk': '키오스크 전환',
  'TV connected': 'TV 연결됨',
  'TV offline': 'TV 오프라인',
  'Settings': '설정',
  'Recover saved kiosks?': '저장된 키오스크를 복구할까요?',
  'Keep readable pairings and replace damaged records. The previous encrypted data will be retained when available. You may need to pair again.': '읽을 수 있는 연결 정보를 유지하고 손상된 기록을 교체합니다. 가능한 경우 기존 암호화 데이터를 보관합니다. 다시 페어링해야 할 수도 있습니다.',
  'Recover': '복구',
  'Recover saved kiosks': '저장된 키오스크 복구',
  'Choose a kiosk': '키오스크 선택',
  'Connect to the same Wi-Fi or local network as the TV.':
      'TV와 같은 Wi-Fi 또는 로컬 네트워크에 연결하세요.',
  'Searching nearby…': '주변 검색 중…',
  'No kiosks online': '온라인 키오스크 없음',
  'Search again': '다시 검색',
  'Your kiosks will appear here. You can also connect by hostname or IP address.':
      '발견된 키오스크가 여기에 표시됩니다. 호스트 이름이나 IP 주소로 연결할 수도 있습니다.',
  'Make sure the kiosk is running and local network access is allowed. You can also enter its address below.':
      '키오스크가 켜져 있고 로컬 네트워크 접근이 허용되었는지 확인하세요. 아래에서 주소를 직접 입력할 수도 있습니다.',
  'Enter an address': '주소 입력',
  'Offline': '오프라인',
  'Tap to pair': '탭하여 페어링',
  'Paired': '페어링됨',
  'Kiosk options': '키오스크 옵션',
  'Remove this pairing and its session from this phone.':
      '이 휴대폰에서 페어링 정보와 세션을 삭제합니다.',
  'Forget': '삭제',
  'Identify TV': 'TV 확인',
  'Forget kiosk': '키오스크 삭제',
  'Enter a hostname or IP address, with an optional port.':
      '호스트 이름이나 IP 주소를 입력하세요. 포트는 선택 사항입니다.',
  'Hostname or IP': '호스트 이름 또는 IP 주소',
  'For example, 192.168.1.50 or kiosk.local:8443':
      '예시 192.168.1.50 또는 kiosk.local:8443',
  'Connect': '연결',
  'Match the TV': 'TV 기호 확인',
  'Check the bottom-right corner of the TV. Continue only if all five symbols match in order.':
      'TV 오른쪽 아래를 확인하세요. 다섯 기호의 순서가 모두 일치할 때만 계속하세요.',
  'They match': '일치합니다',
  'Cancel': '취소',
  'Create administrator': '관리자 생성',
  'Sign in': '로그인',
  'Set a username and password to manage this kiosk.':
      '키오스크를 관리할 사용자 이름과 비밀번호를 설정하세요.',
  'Use the account for this kiosk, separate from your Planning Center account.':
      'Planning Center 계정과 별도로 이 키오스크에 등록한 계정을 사용하세요.',
  'Username': '사용자 이름',
  'Password': '비밀번호',
  'Show password': '비밀번호 표시',
  'Hide password': '비밀번호 숨기기',
  'Create account': '계정 생성',
  'Ready for service': '예배 준비 완료',
  'Load a saved service or import an upcoming plan from Planning Center.':
      '저장된 예배를 불러오거나 Planning Center에서 예정된 순서를 가져오세요.',
  'Choose service': '예배 선택',
  'Services': '예배 목록',
  'Up next   ': '다음   ',
  'Follow scheduled time': '예약 시간에 맞추기',
  'Following schedule': '일정에 따라 진행 중',
  'Using timer controls or selecting an item returns to manual timing.':
      '타이머를 조작하거나 항목을 선택하면 수동 모드로 돌아갑니다.',
  'Overtime': '시간 초과',
  'Time low': '종료 임박',
  'Remaining': '남은 시간',
  'Paused': '일시정지',
  'Scheduled': '예약됨',
  'Running': '진행 중',
  'Next': '다음',
  'Back': '이전',
  'Pause': '일시정지',
  'Start': '시작',
  'Reset and pause current item': '현재 항목 초기화 및 일시정지',
  'Reset': '초기화',
  'Service order': '예배 순서',
  'Pre-service': '예배 전',
  'Untimed': '시간 미지정',
  'Untitled item': '제목 없는 항목',
  'Pre-service starts in': '예배 준비 시작까지',
  'Service starts in': '예배 시작까지',
  'Service complete': '예배 완료',
  'Close': '닫기',
  'Choose a start time to advance through timed items automatically.':
      '시간이 지정된 항목을 자동으로 진행하려면 시작 시간을 선택하세요.',
  'Service': '예배',
  'Follow schedule?': '일정에 맞춰 진행할까요?',
  'Follow': '적용',
  'Import from Planning Center': 'Planning Center에서 가져오기',
  'No saved services yet. Import a plan to get started.':
      '저장된 예배가 없습니다. 순서를 가져와 시작하세요.',
  'Untitled service': '제목 없는 예배',
  'Loaded': '불러옴',
  'Disconnect Planning Center': 'Planning Center 연결 해제',
  'Disconnect Planning Center?': 'Planning Center 연결을 해제할까요?',
  'Planning Center disconnected.': 'Planning Center 연결이 해제되었습니다.',
  'You can keep controlling the loaded timer. Sign in again to import or load another plan.':
      '불러온 타이머를 계속 조작할 수 있습니다. 다른 순서를 가져오거나 불러오려면 다시 로그인하세요.',
  'Sign in to Planning Center': 'Planning Center에 로그인',
  'Welcome to Service Timer': 'Service Timer에 오신 것을 환영합니다',
  'Choose how you sign in to your kiosks.': '키오스크에 로그인할 방법을 선택하세요.',
  'Sign in with Planning Center': 'Planning Center로 로그인',
  'Control the kiosks that belong to your church with your own account.':
      '내 계정으로 우리 교회의 키오스크를 제어합니다.',
  'Continue local only': '로컬 전용으로 계속',
  'You need the username and password of each kiosk that you control.':
      '제어할 키오스크마다 사용자 이름과 비밀번호가 필요합니다.',
  'You can change this later in the app preferences.':
      '나중에 앱 환경설정에서 바꿀 수 있습니다.',
  'Use a Planning Center account from the church that this kiosk belongs to.':
      '이 키오스크가 속한 교회의 Planning Center 계정을 사용하세요.',
  'An administrator must connect this kiosk to Planning Center first. Use a kiosk account for now.':
      '먼저 관리자가 이 키오스크를 Planning Center에 연결해야 합니다. 지금은 키오스크 계정을 사용하세요.',
  'Continue with Planning Center': 'Planning Center로 계속',
  'Or use a kiosk account': '또는 키오스크 계정 사용',
  'Account': '계정',
  'Local only': '로컬 전용',
  'Each kiosk asks for its own username and password.':
      '키오스크마다 사용자 이름과 비밀번호를 입력합니다.',
  'Signed in with Planning Center': 'Planning Center로 로그인됨',
  'Sign out and use local only': '로그아웃하고 로컬 전용으로 사용',
  'Sign out of Planning Center?': 'Planning Center에서 로그아웃할까요?',
  'Kiosks that you opened with this account will ask you to sign in again.':
      '이 계정으로 연 키오스크에는 다시 로그인해야 합니다.',
  'This kiosk belongs to another church. Use a Planning Center account from that church, or a kiosk account.':
      '다른 교회에 속한 키오스크입니다. 해당 교회의 Planning Center 계정이나 키오스크 계정을 사용하세요.',
  'This kiosk belongs to another church. Disconnect Planning Center first to change it.':
      '다른 교회에 속한 키오스크입니다. 변경하려면 먼저 Planning Center 연결을 해제하세요.',
  'This sign-in belongs to another kiosk, so it was stopped. Scan the code on the kiosk screen and try again.':
      '다른 키오스크의 로그인이어서 중단했습니다. 키오스크 화면의 코드를 스캔한 후 다시 시도하세요.',
  'Planning Center did not say who signed in. Try again.':
      'Planning Center에서 로그인한 사용자를 확인하지 못했습니다. 다시 시도하세요.',
  'Planning Center could not complete the sign-in. Check your internet connection and try again.':
      'Planning Center 로그인을 완료하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.',
  'This Planning Center sign-in has expired or is invalid. Start again.':
      'Planning Center 로그인이 만료되었거나 올바르지 않습니다. 다시 시작하세요.',
  'Planning Center sign-in was canceled. Sign in when you are ready.':
      'Planning Center 로그인이 취소되었습니다. 준비되면 다시 로그인하세요.',
  'Planning Center sign-in was not completed. Try again.':
      'Planning Center 로그인이 완료되지 않았습니다. 다시 시도하세요.',
  'Planning Center sign-in was interrupted. Try again.':
      'Planning Center 로그인이 중단되었습니다. 다시 시도하세요.',
  'Scan the code on the kiosk screen.': '키오스크 화면의 코드를 스캔하세요.',
  'Set up this kiosk?': '이 키오스크를 설정할까요?',
  'Upcoming plans': '예정된 순서',
  'No new upcoming plans.': '새로 가져올 순서가 없습니다.',
  'The first item will appear paused on the TV, replacing the current countdown.':
      '현재 카운트다운이 교체되고 첫 번째 항목이 일시정지된 상태로 TV에 표시됩니다.',
  'Load': '불러오기',
  'Display settings': '화면 설정',
  'Show on TV': 'TV에 표시',
  'Show idle screen': '대기 화면 표시',
  'Sign out': '로그아웃',
  'Clear the timer?': '타이머를 지울까요?',
  'The countdown will stop and the TV will return to the idle screen.':
      '카운트다운을 중지하고 TV를 대기 화면으로 전환합니다.',
  'Clear timer': '타이머 지우기',
  'Enter 0–3600 seconds.': '0~3600초 사이의 값을 입력하세요.',
  'Warning in seconds': '경고 시점(초)',
  'Highlight the countdown with this much time left (0–3600).':
      '남은 시간이 이 값에 도달하면 카운트다운을 강조합니다(0~3600초).',
  'Show next item': '다음 항목 표시',
  'Save': '저장',
  'Focus mode': '집중 모드',
  'Exit focus mode': '집중 모드 종료',
  'Lock controls': '조작 잠금',
  'Unlock controls': '조작 잠금 해제',
  'Unlock controls?': '조작 잠금을 해제할까요?',
  'This device will be able to change the live timer again.':
      '이 기기에서 다시 실시간 타이머를 변경할 수 있습니다.',
  'Controls locked': '조작 잠김',
  'Tap to unlock': '탭하여 잠금 해제',
  'Read-only on this device': '이 기기에서 보기만 가능',
  'Showing the last sync. Tap to retry.': '마지막 동기화 상태입니다. 탭하여 다시 시도하세요.',
  'App preferences': '앱 설정',
  'Demo service': '예배 데모',
  'Practice mode': '연습 모드',
  'Try the demo': '데모 체험',
  'Exit demo': '데모 종료',
  'Connection guide': '연결 안내',
  'Connect your first kiosk': '첫 키오스크 연결',
  'Join the kiosk network': '키오스크 네트워크 연결',
  'Use the same Wi-Fi as the TV. Allow local network access on your phone.':
      'TV와 같은 Wi-Fi에 연결하고 휴대폰에서 로컬 네트워크 접근을 허용하세요.',
  'Choose the TV': 'TV 선택',
  'Tap its name or enter its hostname or IP address.':
      'TV 이름을 탭하거나 호스트 이름 또는 IP 주소를 입력하세요.',
  'Compare five symbols': '다섯 기호 비교',
  'Check the symbols on the TV in order before confirming. Then sign in with the kiosk account.':
      'TV와 같은 순서인지 확인한 뒤 키오스크 계정으로 로그인하세요.',
  'Find a kiosk': '키오스크 찾기',
  'Favorite kiosk': '즐겨찾는 키오스크',
  'Add to favorites': '즐겨찾기에 추가',
  'Remove favorite': '즐겨찾기 해제',
  'Excellent': '매우 좋음',
  'Good': '좋음',
  'Slow': '느림',
  'Reconnecting…': '다시 연결 중…',
  'Checking…': '확인 중…',
  'Connection details': '연결 진단',
  'Connection': '연결 상태',
  'Response time': '응답 시간',
  'Last synchronized': '마지막 동기화',
  'Missed updates': '동기화 실패 횟수',
  'TV display': 'TV 화면',
  'Local discovery': '로컬 검색',
  'Unavailable': '사용 불가',
  'Available': '사용 가능',
  'Idle': '대기 중',
  'Kiosks found': '발견된 키오스크',
  'Saved pairings': '저장된 페어링',
  'Secure storage': '보안 저장소',
  'Needs attention': '확인 필요',
  'Check Wi-Fi and local network permission. If discovery fails, enter the address manually. After a certificate change, compare the symbols again.': 'Wi-Fi와 로컬 네트워크 권한을 확인하세요. 검색이 되지 않으면 주소를 직접 입력하세요. 인증서가 변경되었다면 기호를 다시 비교하세요.',
  'Sync now': '지금 동기화',
  'sec': '초',
  'min': '분',
  'Add': '추가',
  'Subtract': '차감',
  'Timer controls': '타이머 조작',
  'Observer mode': '관찰 모드',
  'Hide timer controls on this device. Anyone using this phone can turn them back on.':
      '이 기기에서 타이머 조작 버튼을 숨깁니다. 이 휴대폰을 사용하는 누구나 다시 표시할 수 있습니다.',
  'Haptic feedback': '햅틱 피드백',
  'Feel confirmed actions, low time and overtime.':
      '조작 완료, 종료 임박, 시간 초과 시 진동으로 알립니다.',
  'Time adjustment': '시간 조정 단위',
  'Sub-minute steps are available in the demo only.':
      '1분 미만의 조정은 데모에서만 사용할 수 있습니다.',
  'The kiosk applies longer adjustments in one-minute steps.':
      '키오스크는 긴 조정도 1분씩 나누어 적용합니다.',
  'Appearance': '화면 모드',
  'System': '시스템 설정',
  'Light': '라이트',
  'Dark': '다크',
  'Language': '언어',
  'Accessibility': '손쉬운 사용',
  'Reduce motion': '동작 줄이기',
  'Minimize transitions and animated controls.': '화면 전환과 컨트롤의 움직임을 줄입니다.',
  'Colorblind-friendly colors': '색각 보정 색상',
  'Use blue, amber and magenta alongside status labels and icons.':
      '상태 문구와 아이콘에 파란색, 주황색, 자홍색을 사용합니다.',
  'Privacy': '개인정보 보호',
  'Biometric app lock': '생체 인증 잠금',
  'Unlock after leaving the app with biometrics or device credentials.':
      '앱을 다시 열 때 생체 정보 또는 기기 잠금 방식으로 인증합니다.',
  'Set up biometrics on a supported device to use app lock.':
      '지원되는 기기에서 생체 정보를 등록하면 앱 잠금을 사용할 수 있습니다.',
  'Verification failed. Try again.': '인증에 실패했습니다. 다시 시도하세요.',
  'Home screen widget': '홈 화면 위젯',
  'Show the timer and next item outside the app. Add Service Timer from your home screen widget picker.':
      '앱 밖에서도 타이머와 다음 항목을 표시합니다. 홈 화면 위젯 목록에서 Service Timer를 추가하세요.',
  'The widget counts from the last sync. Reopen the app to refresh. Locking the app hides the timer. Demo services stay private.':
      '마지막 동기화 시점을 기준으로 계산합니다. 앱을 열어 갱신하세요. 앱을 잠그면 타이머가 숨겨지고 데모는 표시되지 않습니다.',
  'Service Timer is locked': 'Service Timer 잠김',
  'Unlock': '잠금 해제',
  'Could not unlock. Try again.': '잠금을 해제할 수 없습니다. 다시 시도하세요.',
  'Could not save preferences or refresh the widget. Try again.':
      '앱 설정을 저장하거나 위젯을 갱신할 수 없습니다. 다시 시도하세요.',
  'Search name, date or type': '이름, 날짜 또는 유형 검색',
  'Service type': '예배 유형',
  'Service date': '예배 날짜',
  'All types': '모든 유형',
  'All dates': '모든 날짜',
  'No matching services.': '일치하는 예배가 없습니다.',
  'Timeline': '타임라인',
  'Service progress': '예배 진행률',
  'Scheduled end': '예정 종료',
  'Est. finish': '예상 종료',
  'If started now': '지금 시작하면',
  'TV verified.': 'TV를 확인했습니다.',
  'Some saved kiosks could not be read. Changes will be kept only for this session.':
      '일부 키오스크를 읽을 수 없습니다. 변경 사항은 현재 세션에만 유지됩니다.',
  'Secure storage could not be opened. Changes will be kept only for this session. Restart the app to retry.':
      '보안 저장소를 열 수 없습니다. 변경 사항은 현재 세션에만 유지됩니다. 앱을 재시작해 다시 시도하세요.',
  'Secure storage could not save changes. Sign-in and pairing are available for this session only until storage recovers.':
      '보안 저장소에 저장할 수 없습니다. 복구될 때까지 로그인과 페어링은 현재 세션에만 유지됩니다.',
  'Secure storage recovery failed. The saved data remains protected. Try again after restarting.':
      '보안 저장소 복구에 실패했습니다. 저장된 데이터는 보호됩니다. 앱을 재시작해 다시 시도하세요.',
  'Local discovery is unavailable. You can enter an address manually.':
      '로컬 검색을 사용할 수 없습니다. 주소를 직접 입력할 수 있습니다.',
  'Local discovery is unavailable. Enter an address manually.':
      '로컬 검색을 사용할 수 없습니다. 주소를 직접 입력하세요.',
  'Discovery is unavailable. Enter an address manually.':
      '검색을 사용할 수 없습니다. 주소를 직접 입력하세요.',
  'Could not verify that kiosk. Check its HTTPS address, certificate validity and connection.':
      '키오스크를 확인하지 못했습니다. HTTPS 주소, 인증서 유효 기간, 연결 상태를 확인하세요.',
  'Could not start pairing. Check the kiosk and try again.':
      '페어링을 시작하지 못했습니다. 키오스크를 확인하고 다시 시도하세요.',
  'Could not confirm pairing. Try again.': '페어링을 확인할 수 없습니다. 다시 시도하세요.',
  'Could not update secure storage.': '보안 저장소를 갱신할 수 없습니다.',
  'Invalid kiosk authentication response.': '키오스크 인증 응답이 잘못되었습니다.',
  'Kiosk unavailable.': '키오스크를 사용할 수 없습니다.',
  'Choose a paired kiosk.': '페어링된 키오스크를 선택하세요.',
  'Connection interrupted. Check the timer before retrying.':
      '연결이 끊겼습니다. 다시 시도하기 전에 타이머 상태를 확인하세요.',
  'Connection lost. Looking for the kiosk…': '연결이 끊겼습니다. 키오스크를 찾고 있습니다…',
  'Unexpected redirect from kiosk.': '키오스크에서 예기치 않은 리디렉션을 받았습니다.',
  'Kiosk returned an invalid response.': '키오스크의 응답이 잘못되었습니다.',
  'Another phone is pairing. Try again in 30 seconds.':
      '다른 휴대폰이 페어링 중입니다. 30초 후에 다시 시도하세요.',
  'Please wait before pairing again.': '잠시 후 다시 페어링하세요.',
  'The kiosk cannot read its display certificate.': '키오스크에서 화면 인증서를 읽을 수 없습니다.',
  'Pairing expired. Select the kiosk again.': '페어링이 만료되었습니다. 키오스크를 다시 선택하세요.',
  'Waiting for the TV. Check the display and try again.':
      'TV를 기다리는 중입니다. 화면을 확인하고 다시 시도하세요.',
  'too many attempts; try again shortly': '시도 횟수가 너무 많습니다. 잠시 후 다시 시도하세요.',
  'an admin account already exists': '관리자 계정이 이미 있습니다.',
  'username is required': '사용자 이름을 입력하세요.',
  'password must be at least 8 characters': '비밀번호는 8자 이상이어야 합니다.',
  'failed to save config': '설정을 저장할 수 없습니다.',
  'too many failed login attempts; try again shortly':
      '로그인 실패 횟수가 너무 많습니다. 잠시 후 다시 시도하세요.',
  'no admin account yet; set one up first': '먼저 관리자 계정을 만드세요.',
  'invalid username or password': '사용자 이름 또는 비밀번호가 올바르지 않습니다.',
  'authentication required': '로그인이 필요합니다.',
  'no Planning Center API key configured': 'Planning Center API 키를 설정하세요.',
  'Timer changed. Check the current item and retry.':
      '타이머가 변경되었습니다. 현재 항목을 확인하고 다시 시도하세요.',
  'Select a saved service.': '저장된 예배를 선택하세요.',
  'Configure Planning Center in the kiosk panel first.':
      '키오스크 패널에서 먼저 Planning Center를 설정하세요.',
  'Import this service from Planning Center first.':
      '먼저 Planning Center에서 이 예배를 가져오세요.',
  'This plan has no items.': '이 순서에 항목이 없습니다.',
  'Load a service first.': '먼저 예배를 불러오세요.',
  'Invalid command or start time.': '명령 또는 시작 시간이 올바르지 않습니다.',
  'Timer saved. Reconnect the TV and tap Show on TV.':
      '타이머를 저장했습니다. TV를 다시 연결하고 TV에 표시를 탭하세요.',
  'Could not load or save the timer.': '타이머를 불러오거나 저장할 수 없습니다.',
  'Set up {name}?': '{name}을(를) 설정할까요?',
  'Join {ssid} on this phone': '이 휴대폰을 {ssid}에 연결하세요',
  'Forget {name}?': '{name} 연결을 삭제할까요?',
  'Pairing symbols: {symbols}': '페어링 기호 {symbols}',
  '{n}s left': '{n}초 남음',
  '{n} seconds left': '{n}초 남음',
  'Item {index} of {count}': '총 {count}개 중 {index}번째',
  'Current item {index}': '현재 항목 {index}',
  'Load {name}?': '{name}을(를) 불러올까요?',
  'The countdown will follow the plan starting {time}. This replaces the current countdown.':
      '{time}에 시작하는 일정으로 현재 카운트다운을 바꿉니다.',
  '1 second left': '1초 남음',
  '1 kiosk online': '온라인 키오스크 1대',
  '{count} kiosks online': '온라인 키오스크 {count}대',
};

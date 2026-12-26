//! English is the key and the fallback. Look up app text at the call site,
//! never inside widgets, where labels may also be names or messages from users.
use std::{env, sync::OnceLock};

fn choose(preferences: &str) -> &'static str {
    for locale in preferences.split(':') {
        let tag = locale
            .trim()
            .split(['-', '_', '.', '@'])
            .next()
            .unwrap_or_default();
        if tag.eq_ignore_ascii_case("es") {
            return "es";
        }
        if ["en", "C", "POSIX"]
            .iter()
            .any(|name| tag.eq_ignore_ascii_case(name))
        {
            break;
        }
    }
    "en"
}

/// Read the desktop's language preferences once for all threads, including
/// the host and sign-in listener which also run without a GTK main context.
pub fn language() -> &'static str {
    static LANGUAGE: OnceLock<&str> = OnceLock::new();
    LANGUAGE.get_or_init(|| {
        let preferences = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .filter_map(|name| env::var(name).ok())
            .find(|value| !value.trim().is_empty());
        preferences.as_deref().map_or("en", choose)
    })
}

pub fn tr(text: &str) -> &str {
    if language() == "es" {
        spanish(text)
    } else {
        text
    }
}

fn spanish(text: &str) -> &str {
    match text {
        // Command line
        "Service Timer kiosk" => "Quiosco de Service Timer",
        "Usage" => "Uso",
        "show the kiosk screen in a normal window" => {
            "mostrar la pantalla del quiosco en una ventana normal"
        }
        "run without a screen so TVs on the network can follow this kiosk" => {
            "ejecutar sin pantalla para que los televisores de la red puedan seguir este quiosco"
        }
        "print the version" => "mostrar la versión",
        "Environment" => "Variables de entorno",
        "folder for settings, accounts and the certificate" => {
            "carpeta para los ajustes, las cuentas y el certificado"
        }
        "listening ports, with the first (8443) announced to phones" => {
            "puertos de escucha, de los cuales el primero (8443) se anuncia a los teléfonos"
        }
        "1 on a computer that is only a kiosk" => "1 en un equipo dedicado al quiosco",
        "network setup by phone (auto, bluetooth, hotspot, off)" => {
            "configuración de la red por teléfono (auto, bluetooth, hotspot, off)"
        }
        "GitHub repository with releases, as owner/name" => {
            "repositorio de versiones en GitHub con el formato propietario/nombre"
        }
        "SERVICE_TIMER_SETUP must be auto, bluetooth, hotspot or off. Using auto." => {
            "SERVICE_TIMER_SETUP debe ser auto, bluetooth, hotspot u off. Se usará auto."
        }
        "SERVICE_TIMER_UPDATE_REPO must look like owner/name." => {
            "SERVICE_TIMER_UPDATE_REPO debe tener el formato propietario/nombre."
        }
        "Set SERVICE_TIMER_DATA to a folder." => "Indica una carpeta en SERVICE_TIMER_DATA.",
        "SERVICE_TIMER_PORTS must list up to four port numbers." => {
            "SERVICE_TIMER_PORTS debe contener entre uno y cuatro números de puerto."
        }

        // Setup and Planning Center
        "Sign In with Planning Center" => "Iniciar sesión con Planning Center",
        "Cancel" => "Cancelar",
        "Finish in your browser" => "Termina en el navegador",
        "No upcoming plans" => "No hay planes próximos",
        "Could not load plans" => "No se pudieron cargar los planes",
        "Try Again" => "Reintentar",
        "Saved" => "Guardado",
        "Choose a service" => "Elegir un servicio",
        "Username" => "Nombre de usuario",
        "Password (at least 8 characters)" => "Contraseña (mínimo 8 caracteres)",
        "Confirm password" => "Confirmar contraseña",
        "Continue" => "Continuar",
        "Create the administrator" => "Crear la cuenta de administrador",
        "This account controls the kiosk from phones and other computers. It is separate from Planning Center." => {
            "Esta cuenta permite controlar el quiosco desde teléfonos y otros equipos. Es independiente de Planning Center."
        }
        "The passwords do not match." => "Las contraseñas no coinciden.",
        "Connect Planning Center" => "Conectar Planning Center",
        "Sign in with your own Planning Center account in your browser. The kiosk only reads services." => {
            "Inicia sesión en el navegador con tu cuenta de Planning Center. El quiosco solo lee los servicios."
        }
        "Not Now" => "Ahora no",
        "You are signed in" => "Has iniciado sesión",
        "Close this page and return to Service Timer." => {
            "Cierra esta página y vuelve a Service Timer."
        }
        "Planning Center sign-in was cancelled." => {
            "Se canceló el inicio de sesión en Planning Center."
        }
        "Sign-in cancelled" => "Inicio de sesión cancelado",
        "Return to Service Timer to try again." => {
            "Vuelve a Service Timer para intentarlo de nuevo."
        }
        "This page has expired" => "Esta página ha caducado",
        "Return to Service Timer and start again." => "Vuelve a Service Timer y empieza de nuevo.",
        "Another sign-in is open on this computer. Close it and try again." => {
            "Ya hay otro inicio de sesión abierto en este equipo. Ciérralo e inténtalo de nuevo."
        }
        "Sign-in timed out. Try again." => {
            "Se agotó el tiempo para iniciar sesión. Inténtalo de nuevo."
        }
        "Could not start the sign-in." => "No se pudo iniciar el proceso de acceso.",
        "Could not open a browser. Install one, or scan the code on the kiosk screen with your phone." => {
            "No se pudo abrir un navegador. Instala uno o escanea con el teléfono el código de la pantalla del quiosco."
        }
        "The kiosk sent an invalid Planning Center address." => {
            "El quiosco envió una dirección de Planning Center no válida."
        }

        // Desktop and kiosk screen
        "Sign In on This Computer" => "Iniciar sesión en este equipo",
        "Settings" => "Ajustes",
        "Close Screen" => "Cerrar pantalla",
        "Showing the service timer" => "Mostrando el temporizador del servicio",
        "Unexpected error." => "Error inesperado.",
        "Set up Service Timer" => "Configurar Service Timer",
        "Open at login" => "Abrir al iniciar sesión",
        "The kiosk screen appears by itself after this computer restarts." => {
            "La pantalla del quiosco se abre automáticamente al reiniciar el equipo."
        }
        "Kiosk screen" => "Pantalla del quiosco",
        "Phones and TVs stay connected while this app is open." => {
            "Los teléfonos y televisores siguen conectados mientras la aplicación esté abierta."
        }
        "Hide" => "Ocultar",
        "Show" => "Mostrar",
        "Display" => "Monitor",
        "Where the kiosk screen appears" => "Dónde se muestra la pantalla del quiosco",
        "Timer" => "Temporizador",
        "Services" => "Servicios",
        "Phones and displays" => "Teléfonos y pantallas",
        "Accounts" => "Cuentas",
        "This computer" => "Este equipo",
        "Reconnecting to the kiosk…" => "Reconectando al quiosco…",
        "Service Timer Settings" => "Ajustes de Service Timer",
        "Code to scan in Service Timer" => "Código para escanear en Service Timer",
        "Match on phone" => "Compara con el teléfono",
        "Starting…" => "Iniciando…",
        "OK" => "Aceptar",

        // Timer and services
        "Untitled item" => "Elemento sin título",
        "Pre-service starts in" => "La parte previa al servicio empieza en",
        "Service starts in" => "El servicio empieza en",
        "Emergency hold · Stand by" => "Pausa de emergencia · Espera",
        "Paused" => "En pausa",
        "Overtime" => "Tiempo excedido",
        "Service" => "Servicio",
        "This plan is no longer available." => "Este plan ya no está disponible.",
        "Replace the current timer?" => "¿Reemplazar el temporizador actual?",
        "The service loads fresh from Planning Center." => {
            "Se volverá a cargar el servicio desde Planning Center."
        }
        "No service loaded" => "No hay ningún servicio cargado",
        "Add a service from Planning Center first." => {
            "Primero añade un servicio desde Planning Center."
        }
        "Choose a saved service to show it on every screen." => {
            "Elige un servicio guardado para mostrarlo en todas las pantallas."
        }
        "Back" => "Anterior",
        "Start" => "Iniciar",
        "Next" => "Siguiente",
        "Emergency Hold" => "Pausa de emergencia",
        "Undo" => "Deshacer",
        "Release the emergency hold?" => "¿Quitar la pausa de emergencia?",
        "The timer stays paused." => "El temporizador seguirá en pausa.",
        "Release Hold" => "Quitar pausa",
        "Adjust this item" => "Ajustar este elemento",
        "Reset" => "Restablecer",
        "−1 min" => "−1 min",
        "+1 min" => "+1 min",
        "Stage cue: a message for the screens" => "Aviso para las pantallas",
        "Send" => "Enviar",
        "Clear" => "Borrar",
        "Countdown" => "Cuenta atrás",
        "Warning color" => "Color de aviso",
        "Show the next item" => "Mostrar el siguiente elemento",
        "Finishes about" => "Fin previsto",
        "This kiosk" => "Este quiosco",
        "Last change" => "Último cambio",
        "Pause" => "Pausar",
        "Release Hold…" => "Quitar pausa…",
        "Full item length" => "Duración completa",
        "Off" => "Desactivado",
        "1 second left" => "Queda 1 segundo",
        "No services yet" => "Aún no hay servicios",
        "Add an upcoming plan from Planning Center." => "Añade un próximo plan de Planning Center.",
        "Add from Planning Center" => "Añadir desde Planning Center",
        "Clear Screens" => "Limpiar pantallas",
        "On the screens now" => "En las pantallas ahora",
        "Load" => "Cargar",
        "Remove" => "Eliminar",
        "Remove this service?" => "¿Eliminar este servicio?",
        "Show Code on Screens" => "Mostrar código en las pantallas",
        "Connected. The kiosk renews this sign-in by itself." => {
            "Conectado. El quiosco renueva esta sesión automáticamente."
        }
        "Disconnect…" => "Desconectar…",
        "Saved services stay, but no new plans load until someone signs in again." => {
            "Se conservarán los servicios guardados. Para cargar planes nuevos habrá que volver a iniciar sesión."
        }
        "Disconnect Planning Center?" => "¿Desconectar Planning Center?",
        "Disconnect" => "Desconectar",
        "On this computer" => "En este equipo",
        "Opens Planning Center in your browser. The kiosk never sees your password." => {
            "Abre Planning Center en el navegador. El quiosco nunca ve tu contraseña."
        }
        "On your phone" => "En tu teléfono",
        "Open Service Timer on your phone and scan the code on the kiosk screen." => {
            "Abre Service Timer en el teléfono y escanea el código de la pantalla del quiosco."
        }

        // Pairing and accounts
        "Phones" => "Teléfonos",
        "Pair a phone" => "Vincular un teléfono",
        "Scan the code in the Service Timer app. It shows for one minute." => {
            "Escanea el código en la aplicación Service Timer. Se muestra durante un minuto."
        }
        "TV displays" => "Televisores",
        "Follow this kiosk from another TV" => "Seguir este quiosco desde otro televisor",
        "Add…" => "Añadir…",
        "On the TV open Settings, choose Connect external kiosk and enter:" => {
            "En el televisor, abre Ajustes, elige Conectar quiosco externo e introduce estos datos."
        }
        "Address" => "Dirección",
        "Fingerprint" => "Huella digital",
        "Setup code" => "Código de configuración",
        "Online" => "En línea",
        "Offline" => "Sin conexión",
        "Name, for example Main auditorium" => "Nombre, por ejemplo Auditorio principal",
        "Add a TV display" => "Añadir un televisor",
        "Create Code" => "Crear código",
        "Connect the kiosk to the network" => "Conecta el quiosco a la red",
        "Administrator" => "Administrador",
        "Operator" => "Operador",
        "Viewer" => "Espectador",
        "No access" => "Sin acceso",
        "New people" => "Personas nuevas",
        "You" => "Tú",
        "Change Password…" => "Cambiar contraseña…",
        "Edit…" => "Editar…",
        "Remove this account?" => "¿Eliminar esta cuenta?",
        "Role" => "Rol",
        "New password (leave empty to keep)" => "Nueva contraseña (en blanco para conservarla)",
        "Add an account" => "Añadir una cuenta",
        "Save" => "Guardar",
        "Current password" => "Contraseña actual",
        "New password (at least 8 characters)" => "Nueva contraseña (mínimo 8 caracteres)",
        "Confirm new password" => "Confirmar nueva contraseña",
        "Change the administrator password" => "Cambiar la contraseña del administrador",
        "Phones that use this account sign in again." => {
            "Los teléfonos que usan esta cuenta deberán volver a iniciar sesión."
        }
        "Change" => "Cambiar",
        "Administrators change settings, operators run the timer, and viewers only watch." => {
            "Los administradores cambian los ajustes, los operadores controlan el temporizador y los espectadores solo pueden verlo."
        }
        "Planning Center people" => "Personas de Planning Center",
        "Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once." => {
            "Cualquier persona de la iglesia del quiosco puede iniciar sesión con Planning Center. Aparecerá aquí después del primer acceso. Los cambios se aplican de inmediato."
        }
        "Add an Account…" => "Añadir una cuenta…",

        // TV, network and updates
        "TV over HDMI" => "Televisor por HDMI",
        "Power" => "Encendido",
        "Turn On" => "Encender",
        "Turn Off" => "Apagar",
        "Turn the TV on before a service" => "Encender el televisor antes del servicio",
        "Follows the next service or rehearsal time in Planning Center." => {
            "Usa el horario del próximo servicio o ensayo en Planning Center."
        }
        "Minutes before" => "Minutos de antelación",
        "The TV is on" => "El televisor está encendido",
        "The TV is off" => "El televisor está apagado",
        "The TV does not say whether it is on" => "El televisor no indica si está encendido",
        "Restart schedule" => "Reinicios programados",
        "A time such as 04:00 restarts every day. A cron expression with five fields works too. Leave it empty for no restarts." => {
            "Introduce una hora como 04:00 para reiniciar a diario o una expresión cron de cinco campos. Deja el campo en blanco para desactivar los reinicios."
        }
        "Restart at" => "Reiniciar a las",
        "Not connected" => "Sin conexión",
        "Look for Networks" => "Buscar redes",
        "Looking…" => "Buscando…",
        "Connect" => "Conectar",
        "Password" => "Contraseña",
        "Updates" => "Actualizaciones",
        "Version" => "Versión",
        "Check for Updates" => "Buscar actualizaciones",
        "Offer beta versions" => "Ofrecer versiones beta",
        "The kiosk screen goes away for a moment while the new version starts." => {
            "La pantalla del quiosco se ocultará un momento mientras se inicia la nueva versión."
        }
        "Install" => "Instalar",
        "Install…" => "Instalar…",
        "Show Release" => "Ver versión",
        "The update did not finish." => "La actualización no se completó.",
        "Starting the update…" => "Iniciando la actualización…",

        // Errors from the host and its fixed commands
        "The kiosk could not complete this request." => {
            "El quiosco no pudo completar esta solicitud."
        }
        "The kiosk is starting. Try again in a moment." => {
            "El quiosco se está iniciando. Inténtalo de nuevo en un momento."
        }
        "Service Timer is already running." => "Service Timer ya está en ejecución.",
        "Incomplete kiosk identity. Restore the matching certificate and key." => {
            "La identidad del quiosco está incompleta. Restaura el certificado y la clave correspondientes."
        }
        "This took too long." => "Se agotó el tiempo de espera.",
        "Invalid value." => "Valor no válido.",
        "Missing value." => "Falta un valor.",
        "Enter a valid Wi-Fi name and password." => {
            "Introduce un nombre de red wifi y una contraseña válidos."
        }
        "Unknown TV command." => "Comando del televisor desconocido.",
        "Invalid version." => "Versión no válida.",
        "Unknown command." => "Comando desconocido.",
        "The computer has just started." => "El equipo acaba de iniciarse.",

        // Progress and errors received from kiosk/install.sh
        "Checking the download" => "Comprobando la descarga",
        "Installing. This can take a few minutes" => "Instalando. Puede tardar unos minutos",
        "Setting up the kiosk" => "Configurando el quiosco",
        "Installation complete. Service Timer is starting" => {
            "Instalación terminada. Se está iniciando Service Timer"
        }
        "The installation stopped. See: journalctl -u service-timer-update@*" => {
            "La instalación se detuvo. Consulta journalctl -u service-timer-update@*"
        }
        "Run this with sudo." => "Ejecuta este comando con sudo.",
        "KIOSK_SETUP must be auto, bluetooth, hotspot or off." => {
            "KIOSK_SETUP debe ser auto, bluetooth, hotspot u off."
        }
        "Only Ubuntu, Debian and Raspberry Pi OS are supported." => {
            "Solo se admiten Ubuntu, Debian y Raspberry Pi OS."
        }
        "Only 64-bit PCs and 64-bit ARM boards are supported." => {
            "Solo se admiten PC y placas ARM de 64 bits."
        }
        "No release found." => "No se encontró ninguna versión.",
        "This release has no Linux package." => "Esta versión no incluye un paquete para Linux.",
        "Could not download the package." => "No se pudo descargar el paquete.",
        "The download is damaged. Nothing was installed." => {
            "La descarga está dañada. No se instaló nada."
        }
        "An image needs a computer that was never a kiosk, so that every copy makes its own certificate." => {
            "Para crear una imagen, usa un equipo que nunca haya sido un quiosco. Así cada copia generará su propio certificado."
        }
        "The image is ready. Shut down before its first start" => {
            "La imagen está lista. Apaga el equipo antes del primer inicio"
        }
        "The kiosk tls folder must not be a symbolic link." => {
            "La carpeta tls del quiosco no puede ser un enlace simbólico."
        }
        "KIOSK_STAGE_IMAGE must be 0 or 1." => "KIOSK_STAGE_IMAGE debe ser 0 o 1.",
        "KIOSK_PANEL_PORT must be a number from 1 to 65535 without leading zeros." => {
            "KIOSK_PANEL_PORT debe ser un número del 1 al 65535 sin ceros iniciales."
        }
        "Could not look up the latest release. Check the connection or specify KIOSK_VERSION." => {
            "No se pudo consultar la última versión. Comprueba la conexión o indica KIOSK_VERSION."
        }
        "Installing Service Timer requires apt-get." => {
            "Se necesita apt-get para instalar Service Timer."
        }
        "Installing Service Timer requires systemd." => {
            "Se necesita systemd para instalar Service Timer."
        }
        "Start the computer with systemd before installing a dedicated kiosk." => {
            "Inicia el equipo con systemd antes de instalar un quiosco dedicado."
        }
        "KIOSK_DEB must point to a readable package file." => {
            "KIOSK_DEB debe indicar un archivo de paquete que se pueda leer."
        }
        "Install curl and ca-certificates before downloading a release." => {
            "Instala curl y ca-certificates antes de descargar una versión."
        }
        "KIOSK_VERSION must be a release version without a leading v." => {
            "KIOSK_VERSION debe indicar una versión publicada sin la v inicial."
        }
        "An image needs a computer that was never a kiosk." => {
            "Para crear una imagen se necesita un equipo que nunca haya sido un quiosco."
        }
        "Expected exactly one checksum for the package." => {
            "Se esperaba exactamente una suma de verificación para el paquete."
        }

        // Timer control
        "Take control of the timer before making this change." => {
            "Toma el control del temporizador antes de hacer este cambio."
        }
        "Wait for the kiosk to answer and try again." => {
            "Espera a que responda el quiosco y vuelve a intentarlo."
        }
        "Wait for the previous timer change and try again." => {
            "Espera a que termine el cambio anterior del temporizador y vuelve a intentarlo."
        }
        "This kiosk controls the timer." => "Este quiosco controla el temporizador.",
        "Release control" => "Ceder el control",
        "Release control…" => "Ceder el control…",
        "No one controls the timer." => "Nadie tiene el control del temporizador.",
        "Take control" => "Tomar el control",
        "Allow shared control?" => "¿Permitir el control compartido?",
        "All operators can control the timer again." => {
            "Todos los operadores podrán volver a controlar el temporizador."
        }
        "Disable" => "Desactivar",
        "Release another device?" => "¿Quitar el control a otro dispositivo?",
        "Timer control" => "Control del temporizador",
        "One controller at a time" => "Un controlador a la vez",
        "Disable…" => "Desactivar…",
        "Enable" => "Activar",
        "On. Choose Take control on the Timer page before loading or running a service." => {
            "Activado. Elige Tomar el control en Temporizador antes de cargar o iniciar un servicio."
        }
        "Off. Operators can control the timer together." => {
            "Desactivado. Los operadores pueden compartir el control del temporizador."
        }
        "Check timer control and emergency hold before loading a service." => {
            "Comprueba el control del temporizador y la pausa de emergencia antes de cargar un servicio."
        }

        // ProPresenter
        "Missed" => "Omitida",
        "Failed" => "Fallida",
        "Sent" => "Enviada",
        "ProPresenter cues" => "Señales de ProPresenter",
        "Turn on" => "Activar",
        "Turn off" => "Desactivar",
        "On" => "Activado",
        "Set up a connection and cue in ProPresenter settings." => {
            "Configura una conexión y una señal en los ajustes de ProPresenter."
        }
        "Could not load cues" => "No se pudieron cargar las señales",
        "Not set up" => "Sin configurar",
        "Connection" => "Conexión",
        "Set up…" => "Configurar…",
        "Remove connection" => "Eliminar conexión",
        "Saved cues" => "Señales guardadas",
        "Saving changes turns off automatic cues." => {
            "Al guardar los cambios se desactivan las señales automáticas."
        }
        "Loaded service" => "Servicio cargado",
        "Add cue…" => "Añadir señal…",
        "Load a service with plan items first." => {
            "Primero carga un servicio con elementos del plan."
        }
        "No cues saved for this service." => "No hay señales guardadas para este servicio.",
        "Send now…" => "Enviar ahora…",
        "Edit cue" => "Editar señal",
        "Remove cue" => "Eliminar señal",
        "Recent automatic cues" => "Señales automáticas recientes",
        "Private IPv4 address" => "Dirección IPv4 privada",
        "Port" => "Puerto",
        "ProPresenter connection" => "Conexión de ProPresenter",
        "Use a trusted network. ProPresenter receives cues without encryption." => {
            "Usa una red de confianza. ProPresenter recibe las señales sin cifrar."
        }
        "Remove connection?" => "¿Eliminar la conexión?",
        "Saved cues stay with each service." => "Cada servicio conserva sus señales guardadas.",
        "Remove this cue?" => "¿Eliminar esta señal?",
        "This runs the action once, even when automatic cues are off." => {
            "La acción se ejecutará una vez aunque las señales automáticas estén desactivadas."
        }
        "Send to ProPresenter now?" => "¿Enviar a ProPresenter ahora?",
        "Send now" => "Enviar ahora",
        "Test cue sent" => "Señal de prueba enviada",
        "Service item" => "Elemento del servicio",
        "When" => "Cuándo",
        "Seconds left" => "Segundos restantes",
        "Action" => "Acción",
        "Add cue" => "Añadir señal",
        "Item starts" => "Al iniciar el elemento",
        "Time remaining" => "Tiempo restante",
        "Item goes overtime" => "Al exceder el tiempo del elemento",
        "Hold starts" => "Al iniciar la pausa de emergencia",
        "Hold ends" => "Al terminar la pausa de emergencia",
        "Run macro" => "Ejecutar macro",
        "Show stage message" => "Mostrar mensaje de escenario",
        "Clear stage message" => "Borrar mensaje de escenario",
        "Start timer" => "Iniciar temporizador",
        "Stop timer" => "Detener temporizador",
        "Macro ID" => "ID de macro",
        "Stage message" => "Mensaje de escenario",
        "Timer ID" => "ID del temporizador",
        _ => text,
    }
}

// Format complete messages so translations can reorder the values. Both
// formats must reference every named argument or compilation fails.
macro_rules! message {
    ($name:ident($($arg:ident),+), $en:literal, $es:literal) => {
        pub fn $name($($arg: impl std::fmt::Display),+) -> String {
            match language() {
                "es" => format!($es, $($arg = $arg),+),
                _ => format!($en, $($arg = $arg),+),
            }
        }
    };
}
message!(
    unknown_option(flag),
    "Unknown option {flag}",
    "Opción desconocida {flag}"
);
message!(
    start_failed(reason),
    "Could not start. {reason}",
    "No se pudo iniciar. {reason}"
);
message!(
    action_failed(error),
    "This did not work: {error}",
    "No se pudo completar la acción. {error}"
);
message!(
    reconnecting(seconds),
    "Reconnecting · {seconds}s ago",
    "Reconectando · hace {seconds} s"
);
message!(
    spoken_clock(clock),
    "Countdown {clock}",
    "Cuenta atrás {clock}"
);
message!(
    spoken_symbols(symbols),
    "Pairing symbols {symbols}",
    "Símbolos de vinculación {symbols}"
);
message!(
    remote_control(name),
    "Remote in control · {name}",
    "Control remoto · {name}"
);
message!(
    release_control(name),
    "{name} will lose control. The timer keeps running.",
    "{name} perderá el control. El temporizador seguirá en marcha."
);
message!(
    unmatched_item(id),
    "Unmatched item · {id}",
    "Elemento sin coincidencia · {id}"
);
message!(
    cue_countdown(seconds),
    "{seconds} s left",
    "Quedan {seconds} s"
);
message!(load(name), "Load {name}", "Cargar {name}");
message!(
    end_on_time(when),
    "End items on time · {when}",
    "Terminar a tiempo · {when}"
);
message!(
    follow_clock(when),
    "Follow the clock · {when}",
    "Seguir el horario · {when}"
);
message!(
    seconds_left(seconds),
    "{seconds} seconds left",
    "Quedan {seconds} segundos"
);
message!(time_left(time), "{time} left", "Quedan {time}");
message!(
    behind(time, difference),
    "{time} · {difference} behind",
    "{time} · {difference} de retraso"
);
message!(
    ahead(time, difference),
    "{time} · {difference} ahead",
    "{time} · {difference} de adelanto"
);
message!(
    remove_service(name),
    "{name} stays in Planning Center.",
    "{name} se conservará en Planning Center."
);
message!(primary(role), "{role} · primary", "{role} · principal");
message!(
    remove_account(username),
    "{username} is signed out everywhere.",
    "Se cerrará la sesión de {username} en todos los dispositivos."
);
message!(
    signal(strength),
    "Signal {strength}%",
    "Señal del {strength} %"
);
message!(
    open_network(strength),
    "Signal {strength}% · open",
    "Señal del {strength} % · red abierta"
);
message!(connect(ssid), "Connect to {ssid}", "Conectar a {ssid}");
message!(
    install(latest),
    "Install version {latest}?",
    "¿Instalar la versión {latest}?"
);
message!(
    open_url(url),
    "Open {url} on another computer.",
    "Abre {url} en otro equipo."
);
message!(
    update_available(version, latest),
    "{version} · {latest} is available",
    "{version} · Versión {latest} disponible"
);
message!(
    current(version),
    "{version} · up to date",
    "{version} · Al día"
);
message!(
    downloading(version),
    "Downloading version {version}",
    "Descargando la versión {version}"
);
message!(
    upgrade_required(system),
    "This release needs {system} or newer. The installed kiosk was not changed.",
    "Esta versión requiere {system} o posterior. No se modificó el quiosco instalado."
);
message!(
    required_folders(data, tls),
    "{data} and {tls} must be folders, not links.",
    "{data} y {tls} deben ser carpetas y no enlaces."
);

/// The installer writes progress in English, including on older installations.
pub fn update_message(text: &str) -> String {
    if let Some(version) = text.strip_prefix("Downloading version ") {
        return downloading(version);
    }
    if let Some(system) = text
        .strip_prefix("This release needs ")
        .and_then(|rest| rest.strip_suffix(" or newer. The installed kiosk was not changed."))
    {
        return upgrade_required(system);
    }
    if let Some((data, tls)) = text
        .strip_suffix(" must be folders, not links.")
        .and_then(|paths| paths.split_once(" and "))
    {
        return required_folders(data, tls);
    }
    tr(text).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_first_supported_desktop_language() {
        for locale in ["es", "es_MX.UTF-8", "ES-419", "es_ES@euro", "fr:es_AR:en"] {
            assert_eq!(choose(locale), "es", "{locale}");
        }
        for locale in [
            "", "en_US:es", "C.UTF-8", "POSIX", "est", "fr_CA", "de:en:es",
        ] {
            assert_eq!(choose(locale), "en", "{locale}");
        }
    }

    #[test]
    fn text_and_values_stay_separate() {
        assert_eq!(spanish("Start"), "Iniciar");
        assert_eq!(spanish("Unknown diagnostic"), "Unknown diagnostic");
        let name = "Start {name}";
        let expected = if language() == "es" {
            "Cargar Start {name}"
        } else {
            "Load Start {name}"
        };
        assert_eq!(load(name), expected);
        assert_eq!(
            update_message("Downloading version 2026.1"),
            downloading("2026.1")
        );
        assert_eq!(update_message("Unknown diagnostic"), "Unknown diagnostic");
    }
}

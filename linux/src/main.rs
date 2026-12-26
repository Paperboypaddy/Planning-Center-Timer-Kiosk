//! Service Timer for Linux: the kiosk screen, its settings and the host that
//! phones connect to, in one program. See docs/DEVELOPMENT.md.
mod clock;
mod colors;
mod host;
mod i18n;
mod options;
mod ui;

use std::process::ExitCode;

fn main() -> ExitCode {
    let options = match options::Options::read() {
        Ok(Some(options)) => options,
        Ok(None) => return ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    if !options.headless {
        return ui::run(options);
    }
    match host::Host::start(&options) {
        Ok(_host) => loop {
            std::thread::park();
        },
        Err(error) => {
            eprintln!("Service Timer could not start: {error}");
            ExitCode::FAILURE
        }
    }
}

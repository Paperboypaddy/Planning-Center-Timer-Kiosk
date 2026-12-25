//! This computer's addresses, and its announcement on the local network.
use mdns_sd::{IfKind, ServiceDaemon, ServiceInfo};
use nix::{ifaddrs::getifaddrs, net::if_::InterfaceFlags};
use std::{collections::BTreeSet, fs, net::Ipv4Addr, path::Path};

/// Addresses a phone could reach. Wi-Fi and Ethernet hide bridges and virtual
/// machines, which a phone cannot reach.
pub fn addresses() -> Vec<Ipv4Addr> {
    let Ok(list) = getifaddrs() else { return Vec::new() };
    let mut all = Vec::new();
    for interface in list {
        let Some(address) = interface.address.and_then(|address| address.as_sockaddr_in().map(|address| address.ip())) else { continue };
        let flags = interface.flags;
        if flags.contains(InterfaceFlags::IFF_UP) && !flags.intersects(InterfaceFlags::IFF_LOOPBACK | InterfaceFlags::IFF_POINTOPOINT) && !address.is_link_local() {
            let physical = Path::new("/sys/class/net").join(&interface.interface_name).join("device").exists();
            all.push((physical, address));
        }
    }
    let physical: Vec<_> = all.iter().filter(|(physical, _)| *physical).map(|(_, address)| *address).collect();
    if physical.is_empty() { all.into_iter().map(|(_, address)| address).collect() } else { physical }
}

pub fn host_name() -> String {
    let name = fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default();
    match name.trim() {
        "" => "kiosk".into(),
        name => name.into(),
    }
}

/// Tells phones on this network about the kiosk. No credentials in the record.
pub struct Announcement {
    daemon: ServiceDaemon,
    current: Option<(String, BTreeSet<Ipv4Addr>)>,
    port: u16,
}

impl Announcement {
    pub fn new(port: u16) -> Option<Self> {
        let daemon = ServiceDaemon::new().ok()?;
        daemon.disable_interface(IfKind::IPv6).ok()?;
        Some(Self { daemon, current: None, port })
    }

    /// Announces again only when the addresses change.
    pub fn update(&mut self, addresses: &[Ipv4Addr]) {
        let wanted: BTreeSet<_> = addresses.iter().copied().collect();
        if self.current.as_ref().is_some_and(|(_, shown)| *shown == wanted) || (wanted.is_empty() && self.current.is_none()) {
            return;
        }
        if let Some((name, _)) = self.current.take() {
            let _ = self.daemon.unregister(&name);
        }
        if wanted.is_empty() {
            return;
        }
        let host = host_name();
        let label = host.split('.').next().unwrap_or("kiosk");
        // The system may already answer for <hostname>.local, so use another.
        let service = ServiceInfo::new(
            "_servicetimer._tcp.local.",
            &format!("Service Timer · {label}"),
            &format!("servicetimer-{}.local.", label.to_ascii_lowercase()),
            &wanted.iter().map(|address| std::net::IpAddr::V4(*address)).collect::<Vec<_>>()[..],
            self.port,
            &[("version", "1")][..],
        );
        if let Ok(service) = service {
            let name = service.get_fullname().to_owned();
            if self.daemon.register(service).is_ok() {
                self.current = Some((name, wanted));
            }
        }
    }
}

impl Drop for Announcement {
    fn drop(&mut self) {
        if let Some((name, _)) = self.current.take()
            && let Ok(done) = self.daemon.unregister(&name)
        {
            let _ = done.recv_timeout(std::time::Duration::from_millis(500));
        }
        let _ = self.daemon.shutdown();
    }
}

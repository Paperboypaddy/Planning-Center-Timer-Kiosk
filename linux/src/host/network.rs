//! This computer's addresses, and its announcement on the local network.
use mdns_sd::{IfKind, ServiceDaemon, ServiceInfo};
use nix::{ifaddrs::getifaddrs, net::if_::InterfaceFlags};
use std::{collections::BTreeSet, fs, net::Ipv4Addr, path::Path};

pub struct Address {
    pub device: String,
    pub address: Ipv4Addr,
    pub prefix: u32,
}

/// Wi-Fi and Ethernet, also below a bridge, a bond or a VLAN.
fn physical(device: &Path, depth: u8) -> bool {
    device.join("device").exists() || (depth > 0 && fs::read_dir(device).into_iter().flatten().flatten()
        .any(|entry| entry.file_name().to_string_lossy().starts_with("lower_") && physical(&entry.path(), depth - 1)))
}

/// Addresses a phone could reach. Wi-Fi and Ethernet hide everything else. A
/// kiosk in a container has neither. A bridge for other containers or a VPN is
/// never the local network.
pub fn addresses() -> Vec<Address> {
    let Ok(list) = getifaddrs() else { return Vec::new() };
    let mut all = Vec::new();
    for interface in list {
        let ip = |address: Option<nix::sys::socket::SockaddrStorage>| address?.as_sockaddr_in().map(|address| address.ip());
        let Some(address) = ip(interface.address) else { continue };
        let flags = interface.flags;
        if flags.contains(InterfaceFlags::IFF_UP) && !flags.intersects(InterfaceFlags::IFF_LOOPBACK | InterfaceFlags::IFF_POINTOPOINT) && !address.is_link_local() {
            let path = Path::new("/sys/class/net").join(&interface.interface_name);
            let physical = physical(&path, 2);
            if physical || !["bridge", "tun_flags"].iter().any(|kind| path.join(kind).exists()) {
                let prefix = ip(interface.netmask).map_or(32, |mask| mask.to_bits().count_ones());
                all.push((physical, Address { device: interface.interface_name, address, prefix }));
            }
        }
    }
    let any = all.iter().any(|(physical, _)| *physical);
    all.into_iter().filter(|(physical, _)| *physical || !any).map(|(_, address)| address).collect()
}

/// For test builds: `device address` on each line of a file.
pub fn pretend(file: &Path) -> Vec<Address> {
    let text = fs::read_to_string(file).unwrap_or_default();
    text.lines().filter_map(|line| line.split_once(' ')).filter_map(|(device, address)| {
        Some(Address { device: device.into(), address: address.parse().ok()?, prefix: 24 })
    }).collect()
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

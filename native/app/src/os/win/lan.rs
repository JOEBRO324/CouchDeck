//! The home network, for waking the streaming PC.
use std::net::Ipv4Addr;
use windows::Win32::NetworkManagement::IpHelper::*;
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::*;

/// This PC's connections: (address, its network's mask, the adapter's own address).
pub fn nets() -> Vec<(Ipv4Addr, Ipv4Addr, String)> {
    let mut out = vec![];
    unsafe {
        let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_SKIP_FRIENDLY_NAME;
        let mut size = 16384u32;
        let mut buf = vec![0u64; size as usize / 8];
        for _ in 0..3 {
            let r = GetAdaptersAddresses(AF_INET.0 as u32, flags, None, Some(buf.as_mut_ptr() as _), &mut size);
            if r == 0 {
                break;
            }
            buf = vec![0u64; size as usize / 8 + 1];
        }
        let mut p = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !p.is_null() {
            let a = &*p;
            if a.OperStatus == IfOperStatusUp && matches!(a.IfType, 6 | 71) {
                let mac = a.PhysicalAddress[..(a.PhysicalAddressLength as usize).min(8)].iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":");
                let mut u = a.FirstUnicastAddress;
                while !u.is_null() {
                    let s = (*u).Address.lpSockaddr as *const SOCKADDR_IN;
                    if !s.is_null() && (*s).sin_family == AF_INET {
                        let ip = Ipv4Addr::from(u32::from_be((*s).sin_addr.S_un.S_addr));
                        let bits = (*u).OnLinkPrefixLength.min(32) as u32;
                        let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
                        if ip.is_private() {
                            out.push((ip, Ipv4Addr::from(mask), mac.clone()));
                        }
                    }
                    u = (*u).Next;
                }
            }
            p = a.Next;
        }
    }
    out
}
/// Devices this PC has heard from lately: (address, the adapter's own address).
pub fn arp() -> Vec<(Ipv4Addr, String)> {
    unsafe {
        let mut size = 0;
        GetIpNetTable(None, &mut size, false);
        let mut buf = vec![0u64; size as usize / 8 + 64];
        size = (buf.len() * 8) as u32;
        if GetIpNetTable(Some(buf.as_mut_ptr() as _), &mut size, false) != 0 {
            return vec![];
        }
        let t = &*(buf.as_ptr() as *const MIB_IPNETTABLE);
        std::slice::from_raw_parts(t.table.as_ptr(), t.dwNumEntries as usize)
            .iter()
            .filter(|r| r.dwPhysAddrLen == 6 && r.Anonymous.dwType != 2)
            .map(|r| (Ipv4Addr::from(u32::from_be(r.dwAddr)), r.bPhysAddr[..6].iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")))
            .collect()
    }
}
pub fn ping(ip: Ipv4Addr) -> bool {
    unsafe {
        let Ok(h) = IcmpCreateFile() else { return false };
        let data = [0u8; 16];
        let mut r = [0u64; 32];
        let n = IcmpSendEcho(h, u32::from(ip).to_be(), data.as_ptr() as _, 16, None, r.as_mut_ptr() as _, 256, 1000);
        let ok = n > 0 && (*(r.as_ptr() as *const ICMP_ECHO_REPLY)).Status == 0;
        let _ = IcmpCloseHandle(h);
        ok
    }
}
pub fn host_name(ip: Ipv4Addr) -> Option<String> {
    unsafe {
        let mut d = WSADATA::default();
        WSAStartup(0x202, &mut d);
        let mut a = SOCKADDR_IN { sin_family: AF_INET, ..Default::default() };
        a.sin_addr.S_un.S_addr = u32::from(ip).to_be();
        let mut name = [0u8; 256];
        let r = getnameinfo(&a as *const _ as *const SOCKADDR, socklen_t(std::mem::size_of::<SOCKADDR_IN>() as i32), Some(&mut name), None, NI_NAMEREQD as i32);
        let n = name.iter().position(|b| *b == 0)?;
        (r == 0 && n > 0).then(|| String::from_utf8_lossy(&name[..n]).into_owned())
    }
}

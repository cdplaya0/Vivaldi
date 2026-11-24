from __future__ import annotations

import asyncio
import ipaddress
import socket
from collections.abc import Iterable
from dataclasses import asdict, dataclass

from zeroconf import ServiceStateChange, Zeroconf
from zeroconf.asyncio import AsyncServiceBrowser, AsyncServiceInfo, AsyncZeroconf


@dataclass(frozen=True)
class DiscoveredSpeaker:
    name: str
    host: str
    source: str
    port: int | None = None


def local_ipv4_addresses() -> list[str]:
    addresses: set[str] = set()
    try:
        for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            address = item[4][0]
            if not address.startswith("127."):
                addresses.add(address)
    except socket.gaierror:
        pass
    return sorted(addresses)


async def discover_mdns(timeout_seconds: float = 3.0) -> list[DiscoveredSpeaker]:
    found: dict[str, DiscoveredSpeaker] = {}
    pending: set[asyncio.Task[None]] = set()
    zeroconf = AsyncZeroconf()

    async def resolve_service(service_type: str, name: str) -> None:
        info = AsyncServiceInfo(service_type, name)
        if not await info.async_request(zeroconf.zeroconf, timeout=1500) or not info.addresses:
            return
        for raw_address in info.addresses:
            host = socket.inet_ntoa(raw_address)
            found[host] = DiscoveredSpeaker(
                name=info.server or name,
                host=host,
                source="mdns",
                port=info.port,
            )

    def handle_service_state(
        zeroconf: Zeroconf,
        service_type: str,
        name: str,
        state_change: ServiceStateChange,
    ) -> None:
        del zeroconf
        if state_change is ServiceStateChange.Added:
            task = asyncio.create_task(resolve_service(service_type, name))
            pending.add(task)
            task.add_done_callback(pending.discard)

    browser = AsyncServiceBrowser(
        zeroconf.zeroconf,
        [
            "_mozart._tcp.local.",
            "_bangolufsen._tcp.local.",
            "_beocore._tcp.local.",
            "_speakerlink._tcp.local.",
        ],
        handlers=[handle_service_state],
    )
    try:
        await asyncio.sleep(timeout_seconds)
        if pending:
            await asyncio.gather(*pending)
    finally:
        await browser.async_cancel()
        await zeroconf.async_close()
    return sorted(found.values(), key=lambda item: item.host)


async def probe_host(host: str, timeout_seconds: float = 0.25) -> DiscoveredSpeaker | None:
    for port in (80, 443):
        try:
            _reader, writer = await asyncio.wait_for(
                asyncio.open_connection(host, port),
                timeout=timeout_seconds,
            )
            writer.close()
            await writer.wait_closed()
            if port == 443:
                continue
            return DiscoveredSpeaker(name=host, host=host, source="lan", port=port)
        except (TimeoutError, OSError, ConnectionError):
            continue
    return None


async def discover_lan(subnets: Iterable[str] | None = None, timeout_seconds: float = 0.18) -> list[DiscoveredSpeaker]:
    if subnets is None:
        subnets = []
        for address in local_ipv4_addresses():
            subnets.append(str(ipaddress.ip_interface(f"{address}/24").network))

    hosts: set[str] = set()
    for subnet in subnets:
        network = ipaddress.ip_network(subnet, strict=False)
        if network.prefixlen < 24:
            raise ValueError("LAN discovery is limited to /24 or smaller networks")
        hosts.update(str(address) for address in network.hosts())

    if len(hosts) > 1024:
        raise ValueError("LAN discovery is limited to 1024 addresses")

    results = await asyncio.gather(
        *(probe_host(host, timeout_seconds) for host in hosts),
        return_exceptions=True,
    )
    return sorted(
        (result for result in results if isinstance(result, DiscoveredSpeaker)),
        key=lambda item: item.host,
    )


def discovered_as_dict(items: Iterable[DiscoveredSpeaker]) -> list[dict[str, object]]:
    return [asdict(item) for item in items]

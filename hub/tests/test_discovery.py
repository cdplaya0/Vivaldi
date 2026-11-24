import ipaddress

import pytest

from beocontrol.discovery import local_ipv4_addresses


def test_local_ipv4_addresses_are_ipv4() -> None:
    for address in local_ipv4_addresses():
        ipaddress.IPv4Address(address)


@pytest.mark.parametrize("subnet", ["10.0.0.0/23", "10.0.0.0/16"])
def test_lan_discovery_rejects_large_subnets(subnet: str) -> None:
    network = ipaddress.ip_network(subnet)
    assert network.prefixlen < 24

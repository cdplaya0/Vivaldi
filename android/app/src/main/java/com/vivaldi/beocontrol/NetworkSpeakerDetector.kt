package com.vivaldi.beocontrol

import android.content.Context
import android.net.ConnectivityManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

data class NetworkSpeakerCandidate(
    val name: String,
    val host: String,
    val source: String,
)

class NetworkSpeakerDetector(private val context: Context) {
    private val nsdManager = context.getSystemService(NsdManager::class.java)
    private val executor = Executors.newFixedThreadPool(32)
    private val discovered = ConcurrentHashMap<String, NetworkSpeakerCandidate>()
    private val listeners = mutableListOf<NsdManager.DiscoveryListener>()
    private var multicastLock: WifiManager.MulticastLock? = null

    fun localIpv4Address(): String? {
        val connectivityManager =
            context.getSystemService(ConnectivityManager::class.java)
        val network = connectivityManager?.activeNetwork
        val properties = connectivityManager?.getLinkProperties(network)
        properties?.linkAddresses
            ?.mapNotNull { it.address as? Inet4Address }
            ?.firstOrNull { !it.isLoopbackAddress }
            ?.hostAddress
            ?.let { return it }

        @Suppress("DEPRECATION")
        val wifiManager =
            context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val address = wifiManager?.connectionInfo?.ipAddress ?: 0
        if (address == 0) return null
        return listOf(
            address and 0xff,
            address shr 8 and 0xff,
            address shr 16 and 0xff,
            address shr 24 and 0xff,
        ).joinToString(".")
    }

    fun start(onCandidates: (List<NetworkSpeakerCandidate>) -> Unit) {
        stop()
        discovered.clear()
        val wifiManager =
            context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        multicastLock = wifiManager?.createMulticastLock("beocontrol-mdns")?.apply {
            setReferenceCounted(false)
            acquire()
        }
        startMdns(onCandidates)
        val address = localIpv4Address()
        if (address != null) scanLan(address, onCandidates)
    }

    private fun startMdns(onCandidates: (List<NetworkSpeakerCandidate>) -> Unit) {
        val serviceTypes = listOf(
            "_mozart._tcp.",
            "_bangolufsen._tcp.",
            "_beocore._tcp.",
            "_speakerlink._tcp.",
        )
        for (type in serviceTypes) {
            val listener = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(serviceType: String) = Unit

                override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                    nsdManager?.resolveService(
                        serviceInfo,
                        object : NsdManager.ResolveListener {
                            override fun onResolveFailed(
                                serviceInfo: NsdServiceInfo,
                                errorCode: Int,
                            ) = Unit

                            override fun onServiceResolved(resolved: NsdServiceInfo) {
                                val host = resolved.hostAddress
                                    ?.takeIf { it.contains(".") }
                                    ?: return
                                addCandidate(
                                    resolved.serviceName,
                                    host,
                                    "mDNS",
                                    onCandidates,
                                )
                            }
                        },
                    )
                }

                override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
                override fun onDiscoveryStopped(serviceType: String) = Unit
                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            }
            listeners.add(listener)
            nsdManager?.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
        }
    }

    private fun scanLan(address: String, onCandidates: (List<NetworkSpeakerCandidate>) -> Unit) {
        val parts = address.split(".")
        if (parts.size != 4) return
        val prefix = parts.take(3).joinToString(".")

        for (index in 1..254) {
            val host = "$prefix.$index"
            executor.execute {
                if (probeTcp(host, 80) || probeTcp(host, 443)) {
                    addCandidate(host, host, "LAN", onCandidates)
                }
            }
        }
    }

    private fun probeTcp(host: String, port: Int): Boolean =
        try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress(host, port), 180)
            }
            true
        } catch (_: Exception) {
            false
        }

    private fun addCandidate(
        name: String,
        host: String,
        source: String,
        onCandidates: (List<NetworkSpeakerCandidate>) -> Unit,
    ) {
        discovered[host] = NetworkSpeakerCandidate(name, host, source)
        onCandidates(discovered.values.sortedBy { it.host })
    }

    fun stop() {
        listeners.forEach { listener ->
            try {
                nsdManager?.stopServiceDiscovery(listener)
            } catch (_: IllegalArgumentException) {
                // Discovery may already have stopped.
            }
        }
        listeners.clear()
        multicastLock?.let { lock ->
            if (lock.isHeld) lock.release()
        }
        multicastLock = null
    }
}

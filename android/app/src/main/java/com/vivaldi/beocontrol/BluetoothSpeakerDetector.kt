package com.vivaldi.beocontrol

import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build

data class BluetoothSpeakerCandidate(
    val name: String,
    val address: String,
)

class BluetoothSpeakerDetector(private val context: Context) {
    private var receiver: BroadcastReceiver? = null

    fun bondedSpeakers(onCandidates: (List<BluetoothSpeakerCandidate>) -> Unit) {
        val bluetoothManager = context.getSystemService(BluetoothManager::class.java)
        val adapter = bluetoothManager?.adapter
        val candidates = adapter?.bondedDevices
            ?.map { BluetoothSpeakerCandidate(it.name ?: "Unknown speaker", it.address) }
            ?: emptyList()
        onCandidates(candidates)
    }

    fun startScan(onCandidates: (List<BluetoothSpeakerCandidate>) -> Unit) {
        val bluetoothManager = context.getSystemService(BluetoothManager::class.java)
        val adapter = bluetoothManager?.adapter ?: return
        val devices = mutableMapOf<String, BluetoothSpeakerCandidate>()

        receiver?.let { context.unregisterReceiver(it) }
        receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val device = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                }
                val name = device?.name ?: "Unknown speaker"
                val address = device?.address
                if (address != null) {
                    devices[address] = BluetoothSpeakerCandidate(name, address)
                }
                onCandidates(devices.values.toList())
            }
        }
        context.registerReceiver(
            receiver,
            IntentFilter(BluetoothDevice.ACTION_FOUND),
        )
        adapter.startDiscovery()
    }

    fun stop() {
        receiver?.let { context.unregisterReceiver(it) }
        receiver = null
        val bluetoothManager = context.getSystemService(BluetoothManager::class.java)
        bluetoothManager?.adapter?.cancelDiscovery()
    }
}

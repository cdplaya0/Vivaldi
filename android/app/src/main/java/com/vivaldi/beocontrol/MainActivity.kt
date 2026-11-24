package com.vivaldi.beocontrol

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private lateinit var bluetoothDetector: BluetoothSpeakerDetector
    private lateinit var networkDetector: NetworkSpeakerDetector
    private lateinit var bluetoothPermissionRequest: androidx.activity.result.ActivityResultLauncher<Array<String>>

    private fun scanBluetooth(onCandidates: (List<BluetoothSpeakerCandidate>) -> Unit) {
        val required = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }
        val missing = required.filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            bluetoothPermissionRequest.launch(required)
            return
        }
        bluetoothDetector.startScan(onCandidates)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        bluetoothDetector = BluetoothSpeakerDetector(this)
        networkDetector = NetworkSpeakerDetector(this)
        bluetoothPermissionRequest = registerForActivityResult(
            ActivityResultContracts.RequestMultiplePermissions()
        ) { permissions ->
            if (permissions.values.all { it }) {
                bluetoothDetector.bondedSpeakers { }
            }
        }
        setContent {
            BeocontrolTheme {
                ControlScreen(
                    onBluetoothScan = ::scanBluetooth,
                    onNetworkScan = { callback ->
                        networkDetector.start(callback)
                    },
                    onBluetoothBonded = {
                        val missing = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
                        } else {
                            checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                        }
                        if (missing == PackageManager.PERMISSION_GRANTED) {
                            bluetoothDetector.bondedSpeakers(it)
                        } else {
                            bluetoothPermissionRequest.launch(
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                    arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
                                } else {
                                    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
                                }
                            )
                        }
                    },
                )
            }
        }
    }

    override fun onDestroy() {
        bluetoothDetector.stop()
        networkDetector.stop()
        super.onDestroy()
    }
}

@Composable
private fun ControlScreen(
    onBluetoothScan: ((List<BluetoothSpeakerCandidate>) -> Unit) -> Unit,
    onNetworkScan: ((List<NetworkSpeakerCandidate>) -> Unit) -> Unit,
    onBluetoothBonded: ((List<BluetoothSpeakerCandidate>) -> Unit) -> Unit,
) {
    val speakerIp = remember { mutableStateOf("") }
    val hubUrl = remember { mutableStateOf("") }
    val token = remember { mutableStateOf("") }
    val volume = remember { mutableFloatStateOf(35f) }
    val bluetoothCandidates = remember { mutableStateListOf<BluetoothSpeakerCandidate>() }
    val networkCandidates = remember { mutableStateListOf<NetworkSpeakerCandidate>() }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Vivaldi", style = MaterialTheme.typography.headlineMedium)
        Card(modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedTextField(
                    value = speakerIp.value,
                    onValueChange = { speakerIp.value = it },
                    label = { Text("Speaker IP") },
                )
                OutlinedTextField(
                    value = hubUrl.value,
                    onValueChange = { hubUrl.value = it },
                    label = { Text("Hub URL") },
                )
                OutlinedTextField(
                    value = token.value,
                    onValueChange = { token.value = it },
                    label = { Text("Hub API token") },
                )
                Text("Volume")
                Slider(
                    value = volume.floatValue,
                    onValueChange = { volume.floatValue = it },
                    valueRange = 0f..100f,
                )
                Button(onClick = { /* Direct-first transport call will be added with API contract. */ }) {
                    Text("Apply volume")
                }
                Button(onClick = {
                    bluetoothCandidates.clear()
                    onBluetoothBonded { candidates ->
                        bluetoothCandidates.clear()
                        bluetoothCandidates.addAll(candidates)
                    }
                }) {
                    Text("Add Bluetooth devices")
                }
                Button(onClick = {
                    bluetoothCandidates.clear()
                    onBluetoothScan { candidates ->
                        bluetoothCandidates.clear()
                        bluetoothCandidates.addAll(candidates)
                    }
                }) {
                    Text("Scan Bluetooth")
                }
                Button(onClick = {
                    networkCandidates.clear()
                    onNetworkScan { candidates ->
                        networkCandidates.clear()
                        networkCandidates.addAll(candidates)
                    }
                }) {
                    Text("Detect speakers on Wi-Fi/LAN")
                }
                networkCandidates.forEach { candidate ->
                    Card {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(candidate.name)
                            Text("${candidate.host} · ${candidate.source}")
                            Button(onClick = { speakerIp.value = candidate.host }) {
                                Text("Use this IP")
                            }
                        }
                    }
                }
                bluetoothCandidates.forEach { candidate ->
                    Card {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(candidate.name)
                            Text(candidate.address)
                        }
                    }
                }
            }
        }
    }
}

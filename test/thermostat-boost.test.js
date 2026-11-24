import assert from "node:assert/strict";
import test from "node:test";
import {HmIPDeviceFactory} from "../dist/HmIPDeviceFactory.js";

const Characteristic = {
    CurrentHeatingCoolingState: {COOL: 2, HEAT: 1, OFF: 0},
    CurrentTemperature: "CurrentTemperature",
    FirmwareRevision: "FirmwareRevision",
    On: "On",
    StatusLowBattery: {},
    TargetHeatingCoolingState: {AUTO: 3, COOL: 2, HEAT: 1, OFF: 0},
    TargetTemperature: "TargetTemperature",
    TemperatureDisplayUnits: {CELSIUS: 0},
};

class MockCharacteristic {
    onGet(handler) {
        this.getter = handler;
        return this;
    }

    onSet(handler) {
        this.setter = handler;
        return this;
    }

    setProps() {
        return this;
    }
}

class MockService {
    constructor(displayName, subtype, UUID) {
        this.displayName = displayName;
        this.subtype = subtype;
        this.UUID = UUID;
        this.characteristics = new Map();
        this.updates = [];
    }

    addOptionalCharacteristic() {
        return this;
    }

    emit() {}

    getCharacteristic(characteristic) {
        let instance = this.characteristics.get(characteristic);
        if (!instance) {
            instance = new MockCharacteristic();
            this.characteristics.set(characteristic, instance);
        }
        return instance;
    }

    setCharacteristic() {
        return this;
    }

    updateCharacteristic(characteristic, value) {
        this.updates.push([characteristic, value]);
        return this;
    }
}

class ThermostatService extends MockService {
    static UUID = "Thermostat";

    constructor(displayName, subtype) {
        super(displayName, subtype, "Thermostat");
    }
}

class SwitchService extends MockService {
    static UUID = "Switch";

    constructor(displayName, subtype) {
        super(displayName, subtype, "Switch");
    }
}

const Service = {AccessoryInformation: "AccessoryInformation", Switch: SwitchService, Thermostat: ThermostatService};

function heatingGroup(boostMode) {
    return {
        id: "room1",
        type: "HEATING",
        label: "Room",
        cooling: false,
        setPointTemperature: 20,
        actualTemperature: 19.8,
        humidity: null,
        minTemperature: 5,
        maxTemperature: 30,
        controlMode: "AUTOMATIC",
        valvePosition: 0,
        boostMode,
    };
}

const device = {
    id: "thermostat1",
    type: "HEATING_THERMOSTAT",
    label: "Radiator",
    oem: "eq-3",
    modelType: "HmIP-eTRV-2",
    firmwareVersion: "1.0.0",
    permanentlyReachable: true,
    lastStatusUpdate: 0,
    homeId: "home1",
    functionalChannels: {
        1: {
            functionalChannelType: "HEATING_THERMOSTAT_CHANNEL",
            index: 1,
            groups: ["room1"],
            setPointTemperature: 20,
            valveActualTemperature: 19.8,
            valvePosition: 0,
            temperatureOffset: 0,
            valveState: "ADAPTION_DONE",
        },
    },
};

function createThermostat(deviceConfig, groups = {room1: heatingGroup(false)}, cachedServices = []) {
    class MockHistoryService {
        addEntry() {}
    }

    const apiCalls = [];
    const accessory = {
        context: {device},
        displayName: device.label,
        services: [
            new MockService("Information", undefined, Service.AccessoryInformation),
            new ThermostatService("Radiator"),
            ...cachedServices,
        ],
        UUID: "uuid-thermostat1",
        addService(service) {
            this.services.push(service);
            return service;
        },
        getService(service) {
            return this.services.find((candidate) => candidate.UUID === service || candidate.UUID === service.UUID);
        },
        getServiceById(service, subtype) {
            return this.services.find((candidate) => candidate.UUID === service.UUID && candidate.subtype === subtype);
        },
        removeService(service) {
            this.services.splice(this.services.indexOf(service), 1);
        },
    };
    const platform = {
        api: {hap: {Service: MockService}, updatePlatformAccessories() {}, user: {storagePath: () => "/tmp"}},
        Characteristic,
        config: {devices: [{id: device.id, ...deviceConfig}]},
        connectionReady: true,
        connector: {
            async apiCall(path, body) {
                apiCalls.push([path, body]);
            },
            async command() {},
        },
        customCharacteristic: {characteristic: {ValvePosition: "ValvePosition"}},
        FakeGatoHistoryService: MockHistoryService,
        groups,
        log: {debug() {}, error() {}, info() {}, warn() {}},
        Service,
    };
    const adapter = new HmIPDeviceFactory(platform).create(device, accessory);
    assert.ok(adapter);
    return {accessory, adapter, apiCalls};
}

function boostSwitch(accessory) {
    const service = accessory.getService(Service.Switch);
    assert.ok(service, "thermostat has no boost switch");
    return service;
}

test("boost switch starts and stops boost for the thermostat's heating group", async () => {
    const {accessory, adapter, apiCalls} = createThermostat({boostSwitch: true});
    try {
        const on = boostSwitch(accessory).getCharacteristic(Characteristic.On);
        await on.setter(true);
        await on.setter(false);

        assert.deepEqual(apiCalls, [
            ["group/heating/setBoost", {groupId: "room1", boost: true}],
            ["group/heating/setBoost", {groupId: "room1", boost: false}],
        ]);
    } finally {
        adapter.dispose();
    }
});

test("boost switch follows the boost state of the heating group", () => {
    const groups = {room1: heatingGroup(false)};
    const {accessory, adapter} = createThermostat({boostSwitch: true}, groups);
    try {
        const service = boostSwitch(accessory);
        const on = service.getCharacteristic(Characteristic.On);
        // an inactive boost is pushed as well, so a switch state restored from the Homebridge cache is reset
        assert.deepEqual(service.updates.at(-1), [Characteristic.On, false]);
        assert.equal(on.getter(), false);

        groups.room1 = heatingGroup(true);
        adapter.updateDevice(device, groups);

        assert.equal(on.getter(), true);
        assert.deepEqual(service.updates.at(-1), [Characteristic.On, true]);
    } finally {
        adapter.dispose();
    }
});

test("boost switch keeps its state when the heating group reports no boost state", () => {
    const groups = {room1: heatingGroup(true)};
    const {accessory, adapter} = createThermostat({boostSwitch: true}, groups);
    try {
        groups.room1 = heatingGroup(undefined);
        adapter.updateDevice(device, groups);

        assert.equal(boostSwitch(accessory).getCharacteristic(Characteristic.On).getter(), true);
    } finally {
        adapter.dispose();
    }
});

test("thermostat without the boost option removes a boost switch added earlier", () => {
    const {accessory, adapter} = createThermostat({}, undefined, [new SwitchService("Radiator Boost", "boost")]);
    try {
        assert.equal(accessory.getService(Service.Switch), undefined);
    } finally {
        adapter.dispose();
    }
});

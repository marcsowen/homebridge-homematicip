import assert from "node:assert/strict";
import test from "node:test";

import {HmIPDeviceFactory} from "../dist/HmIPDeviceFactory.js";

const LockTargetState = {SECURED: 1, UNSECURED: 0};
const Characteristic = {
    FirmwareRevision: "FirmwareRevision",
    LockCurrentState: {SECURED: 1, UNKNOWN: 3, UNSECURED: 0},
    LockTargetState,
    Manufacturer: "Manufacturer",
    Model: "Model",
    On: "On",
    SerialNumber: "SerialNumber",
    StatusLowBattery: {},
};

class MockService {
    constructor(displayName, subtype, UUID) {
        this.displayName = displayName;
        this.subtype = subtype;
        this.UUID = UUID;
        this.getters = new Map();
        this.setters = new Map();
        this.updates = [];
    }

    getCharacteristic(characteristic) {
        return {
            onGet: (handler) => {
                this.getters.set(characteristic, handler);
                return this.getCharacteristic(characteristic);
            },
            onSet: (handler) => {
                this.setters.set(characteristic, handler);
                return this.getCharacteristic(characteristic);
            },
        };
    }

    setCharacteristic() {
        return this;
    }

    updateCharacteristic(characteristic, value) {
        this.updates.push([characteristic, value]);
        return this;
    }
}

function serviceClass(UUID) {
    return class extends MockService {
        static UUID = UUID;

        constructor(displayName, subtype) {
            super(displayName, subtype, UUID);
        }
    };
}

const Service = {
    AccessoryInformation: "AccessoryInformation",
    Battery: "Battery",
    LockMechanism: serviceClass("LockMechanism"),
    Switch: serviceClass("Switch"),
};

function lockDevice() {
    return {
        id: "lock1",
        type: "DOOR_LOCK_DRIVE",
        label: "Front door",
        oem: "eQ-3",
        modelType: "HmIP-DLD",
        firmwareVersion: "1.4.8",
        permanentlyReachable: true,
        lastStatusUpdate: 0,
        homeId: "home1",
        functionalChannels: {
            0: {
                functionalChannelType: "DEVICE_OPERATIONLOCK",
                index: 0,
                lowBat: false,
                unreach: false,
                supportedOptionalFeatures: {IOptionalFeatureLowBat: true},
            },
            1: {
                functionalChannelType: "DOOR_LOCK_CHANNEL",
                index: 1,
                lockState: "LOCKED",
                motorState: "STOPPED",
            },
        },
    };
}

function createLock(deviceConfig = {}, cachedServices = []) {
    const commands = [];
    const device = lockDevice();
    const accessory = {
        context: {device},
        displayName: device.label,
        services: [
            new MockService("Information", undefined, Service.AccessoryInformation),
            new MockService("Battery", undefined, Service.Battery),
            ...cachedServices,
        ],
        UUID: "uuid-lock",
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
            this.services = this.services.filter((candidate) => candidate !== service);
        },
    };
    const platform = {
        api: {updatePlatformAccessories() {}},
        Characteristic,
        config: {devices: [{id: device.id, ...deviceConfig}]},
        connector: {
            async command(name, body) {
                commands.push([name, body.targetLockState, body.authorizationPin]);
            },
        },
        groups: {},
        log: {debug() {}, info() {}, warn() {}},
        Service,
    };

    const adapter = new HmIPDeviceFactory(platform).create(device, accessory);
    assert.ok(adapter, "the factory creates an adapter for DOOR_LOCK_DRIVE");
    adapter.updateDevice(device, {});
    const lock = accessory.services.find((service) => service.UUID === Service.LockMechanism.UUID);
    return {
        accessory,
        commands,
        openLatchSwitch: () => accessory.getServiceById(Service.Switch, "openLatch"),
        unlock: () => lock.setters.get(LockTargetState)(LockTargetState.UNSECURED),
    };
}

test("HmIP-DLD has no open latch switch by default", async () => {
    const {commands, openLatchSwitch, unlock} = createLock();

    await unlock();

    assert.equal(openLatchSwitch(), undefined);
    assert.deepEqual(commands, [["setLockState", "UNLOCKED", ""]]);
});

test("open latch switch opens the door and turns itself off", async (t) => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const {commands, openLatchSwitch, unlock} = createLock({openLatchSwitch: true, pin: "1234"});
    const service = openLatchSwitch();

    assert.equal(service.displayName, "Front door Open");
    await service.setters.get("On")(true);
    assert.deepEqual(commands, [["setLockState", "OPEN", "1234"]]);
    assert.equal(service.getters.get("On")(), false);

    assert.deepEqual(service.updates, []);
    t.mock.timers.tick(1000);
    assert.deepEqual(service.updates, [["On", false]]);

    await unlock();
    assert.deepEqual(commands.at(-1), ["setLockState", "UNLOCKED", "1234"]);
});

test("turning the open latch switch off sends nothing", async () => {
    const {commands, openLatchSwitch} = createLock({openLatchSwitch: true});

    await openLatchSwitch().setters.get("On")(false);

    assert.deepEqual(commands, []);
});

test("HmIP-DLD without the option removes an open latch switch added earlier", () => {
    const cached = new Service.Switch("Front door Open", "openLatch");
    const {accessory} = createLock({}, [cached]);

    assert.ok(!accessory.services.includes(cached));
});

import assert from "node:assert/strict";
import test from "node:test";
import {HmIPClimateSensor} from "../dist/devices/HmIPClimateSensor.js";
import {HmIPLightSensor} from "../dist/devices/HmIPLightSensor.js";
import {HmIPMotionDetector} from "../dist/devices/HmIPMotionDetector.js";
import {HmIPWeatherSensor} from "../dist/devices/HmIPWeatherSensor.js";
import {HmIPDeviceFactory} from "../dist/HmIPDeviceFactory.js";

const CurrentHeatingCoolingState = {COOL: 2, HEAT: 1, OFF: 0};
const TargetHeatingCoolingState = {AUTO: 3, COOL: 2, HEAT: 1, OFF: 0};
const TemperatureDisplayUnits = {CELSIUS: 0};
const Characteristic = {
    ContactSensorState: {CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1},
    CurrentAmbientLightLevel: "CurrentAmbientLightLevel",
    CurrentHeatingCoolingState,
    CurrentRelativeHumidity: "CurrentRelativeHumidity",
    CurrentTemperature: "CurrentTemperature",
    FirmwareRevision: "FirmwareRevision",
    Manufacturer: "Manufacturer",
    Model: "Model",
    MotionDetected: "MotionDetected",
    OccupancyDetected: {OCCUPANCY_DETECTED: 1, OCCUPANCY_NOT_DETECTED: 0},
    SerialNumber: "SerialNumber",
    StatusLowBattery: {},
    StatusTampered: {NOT_TAMPERED: 0, TAMPERED: 1},
    TargetHeatingCoolingState,
    TargetTemperature: "TargetTemperature",
    TemperatureDisplayUnits,
};

class MockCharacteristic {
    constructor() {
        this.value = undefined;
    }

    onGet(handler) {
        this.getter = handler;
        return this;
    }

    onSet(handler) {
        this.setter = handler;
        return this;
    }

    setProps(props) {
        this.props = {...this.props, ...props};
        return this;
    }
}

class MockService {
    constructor(displayName, subtype, UUID) {
        this.displayName = displayName;
        this.subtype = subtype;
        this.UUID = UUID;
        this.characteristics = new Map();
        this.sets = [];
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

    setCharacteristic(characteristic, value) {
        this.sets.push([characteristic, value]);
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

        constructor(displayName = UUID, subtype) {
            super(displayName, subtype, UUID);
        }
    };
}

const BatteryService = serviceClass("Battery");
const ContactSensorService = serviceClass("ContactSensor");
const HumiditySensorService = serviceClass("HumiditySensor");
const LightSensorService = serviceClass("LightSensor");
const MotionSensorService = serviceClass("MotionSensor");
const OccupancySensorService = serviceClass("OccupancySensor");
const TemperatureSensorService = serviceClass("TemperatureSensor");
const ThermostatService = serviceClass("Thermostat");
const Service = {
    AccessoryInformation: "AccessoryInformation",
    Battery: BatteryService,
    ContactSensor: ContactSensorService,
    HumiditySensor: HumiditySensorService,
    LightSensor: LightSensorService,
    MotionSensor: MotionSensorService,
    OccupancySensor: OccupancySensorService,
    Switch: serviceClass("Switch"),
    TemperatureSensor: TemperatureSensorService,
    Thermostat: ThermostatService,
};

function createAccessory(device, services = []) {
    const informationService = new MockService("Information", undefined, Service.AccessoryInformation);
    return {
        context: {device},
        displayName: device.label,
        services: [informationService, ...services],
        UUID: `uuid-${device.id}`,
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
}

function createPlatform(config = {}) {
    class MockHistoryService {
        addEntry() {}
    }

    return {
        api: {
            hap: {Service: MockService},
            updatePlatformAccessories() {},
            user: {storagePath: () => "/tmp"},
        },
        Characteristic,
        config,
        connector: {async command() {}},
        customCharacteristic: {
            characteristic: {
                ValvePosition: "ValvePosition",
                WeatherConditionCategory: "WeatherConditionCategory",
                WindSpeed: "WindSpeed",
            },
        },
        FakeGatoHistoryService: MockHistoryService,
        groups: {},
        log: {
            debug() {},
            error() {},
            info() {},
            warn() {},
        },
        Service,
    };
}

function baseDevice(overrides) {
    return {
        id: "device1",
        type: "UNKNOWN",
        label: "Homematic IP name",
        oem: "eq-3",
        modelType: "HmIP device",
        firmwareVersion: "1.0.0",
        permanentlyReachable: true,
        lastStatusUpdate: 0,
        homeId: "home1",
        functionalChannels: {},
        ...overrides,
    };
}

for (const [modelType, type] of [
    ["HmIPW-SPI", "WIRED_PRESENCE_DETECTOR_INDOOR"],
    ["HmIP-SPI", "PRESENCE_DETECTOR_INDOOR"],
]) {
    test(`factory exposes ${modelType} occupancy and propagates presence changes`, () => {
        // Channel layout and fields follow the reference cloud HmIPW-SPI record.
        const device = baseDevice({
            modelType,
            type,
            functionalChannels: {
                0: {
                    functionalChannelType: "DEVICE_BASE",
                    index: 0,
                    unreach: false,
                    lowBat: null,
                    supportedOptionalFeatures: {IOptionalFeatureLowBat: false},
                },
                1: {
                    functionalChannelType: "PRESENCE_DETECTION_CHANNEL",
                    index: 1,
                    presenceDetected: true,
                    currentIllumination: 0,
                    illumination: 50.53,
                    motionBufferActive: false,
                    motionDetectionSendInterval: "SECONDS_60",
                    numberOfBrightnessMeasurements: 7,
                },
            },
        });
        const accessory = createAccessory(device);
        const adapter = new HmIPDeviceFactory(createPlatform()).create(device, accessory);
        const service = accessory.getService(OccupancySensorService);
        const occupancy = Characteristic.OccupancyDetected;

        assert.ok(adapter);
        assert.ok(service);
        assert.equal(service.getCharacteristic(occupancy).getter(), occupancy.OCCUPANCY_DETECTED);
        assert.equal(accessory.getService(BatteryService), undefined);
        assert.equal(service.characteristics.has(Characteristic.StatusTampered), false);

        for (const presenceDetected of [false, true]) {
            adapter.updateDevice(
                {
                    ...device,
                    functionalChannels: {
                        ...device.functionalChannels,
                        1: {...device.functionalChannels[1], presenceDetected},
                    },
                },
                {},
            );
            assert.equal(
                service.getCharacteristic(occupancy).getter(),
                presenceDetected ? occupancy.OCCUPANCY_DETECTED : occupancy.OCCUPANCY_NOT_DETECTED,
            );
        }
        assert.deepEqual(service.updates, [
            [occupancy, occupancy.OCCUPANCY_DETECTED],
            [occupancy, occupancy.OCCUPANCY_NOT_DETECTED],
            [occupancy, occupancy.OCCUPANCY_DETECTED],
        ]);
    });
}

test("factory initializes wall thermostat state after subclass construction", () => {
    const device = baseDevice({
        type: "WALL_MOUNTED_THERMOSTAT_PRO",
        functionalChannels: {
            1: {
                functionalChannelType: "WALL_MOUNTED_THERMOSTAT_PRO_CHANNEL",
                index: 1,
                groups: [],
                setPointTemperature: 21,
                actualTemperature: 19.5,
                humidity: 57,
            },
        },
    });
    const thermostatService = new ThermostatService("Custom thermostat name");
    const accessory = createAccessory(device, [thermostatService]);
    const platform = createPlatform();
    const adapter = new HmIPDeviceFactory(platform).create(device, accessory);

    assert.ok(adapter);
    assert.equal(thermostatService.getCharacteristic(Characteristic.CurrentRelativeHumidity).getter(), 57);
    assert.equal(thermostatService.displayName, "Custom thermostat name");
    adapter.dispose();
});

test("motion illumination updates the optional light service", () => {
    const device = baseDevice({
        type: "MOTION_DETECTOR_INDOOR",
        functionalChannels: {
            1: {
                functionalChannelType: "MOTION_DETECTION_CHANNEL",
                motionDetected: false,
                illumination: 42,
            },
        },
    });
    const motionService = new MotionSensorService("Motion");
    const lightService = new LightSensorService("Light", "LightSensor");
    const accessory = createAccessory(device, [motionService, lightService]);
    const platform = createPlatform({devices: [{id: "device1", lightSensor: true}]});
    const adapter = new HmIPMotionDetector(platform, accessory);

    adapter.updateDevice(device, {});

    assert.deepEqual(lightService.updates, [[Characteristic.CurrentAmbientLightLevel, 42]]);
    assert.deepEqual(motionService.updates, []);
});

test("HmIP-SLO darkness stays within HomeKit's light level range", () => {
    const device = (averageIllumination) =>
        baseDevice({
            type: "LIGHT_SENSOR",
            functionalChannels: {1: {functionalChannelType: "LIGHT_SENSOR_CHANNEL", averageIllumination}},
        });
    const accessory = createAccessory(device(0));
    const adapter = new HmIPLightSensor(createPlatform(), accessory);
    const lightService = accessory.getService(LightSensorService);

    assert.equal(lightService.getCharacteristic(Characteristic.CurrentAmbientLightLevel).getter(), 0.0001);
    adapter.updateDevice(device(0.01), {});
    adapter.updateDevice(device(0), {});
    assert.deepEqual(lightService.updates, [
        [Characteristic.CurrentAmbientLightLevel, 0.01],
        [Characteristic.CurrentAmbientLightLevel, 0.0001],
    ]);
});

test("weather sensor illumination stays within HomeKit's light level range", (t) => {
    const device = (illumination) =>
        baseDevice({
            type: "WEATHER_SENSOR",
            functionalChannels: {1: {functionalChannelType: "WEATHER_SENSOR_CHANNEL", illumination}},
        });
    const accessory = createAccessory(device(0));
    const adapter = new HmIPWeatherSensor(createPlatform(), accessory);
    t.after(() => adapter.dispose());
    const lightService = accessory.getService(LightSensorService);

    for (const [illumination, published] of [
        [3435, 3435],
        [0, 0.0001],
        [120000, 100000],
    ]) {
        adapter.updateDevice(device(illumination), {});
        assert.equal(lightService.getCharacteristic(Characteristic.CurrentAmbientLightLevel).getter(), published);
    }
    assert.deepEqual(lightService.updates, [
        [Characteristic.CurrentAmbientLightLevel, 3435],
        [Characteristic.CurrentAmbientLightLevel, 0.0001],
        [Characteristic.CurrentAmbientLightLevel, 100000],
    ]);
});

test("cached sensor service names are not overwritten during construction", () => {
    const device = baseDevice({type: "TEMPERATURE_HUMIDITY_SENSOR_OUTDOOR"});
    const temperatureService = new TemperatureSensorService("Custom temperature name");
    const humidityService = new HumiditySensorService("Custom humidity name");
    const accessory = createAccessory(device, [temperatureService, humidityService]);

    new HmIPClimateSensor(createPlatform(), accessory);

    assert.equal(temperatureService.displayName, "Custom temperature name");
    assert.equal(humidityService.displayName, "Custom humidity name");
    assert.deepEqual(temperatureService.sets, []);
    assert.deepEqual(humidityService.sets, []);
});

test("factory exposes HmIP-FCI1 as a contact sensor", () => {
    const device = baseDevice({
        type: "FULL_FLUSH_CONTACT_INTERFACE",
        modelType: "HmIP-FCI1",
        functionalChannels: {
            1: {
                functionalChannelType: "MULTI_MODE_INPUT_CHANNEL",
                index: 1,
                binaryBehaviorType: "NORMALLY_CLOSE",
                multiModeInputMode: "BINARY_BEHAVIOR",
                windowState: "CLOSED",
            },
        },
    });
    const accessory = createAccessory(device);
    const adapter = new HmIPDeviceFactory(createPlatform()).create(device, accessory);
    const contactService = accessory.getService(ContactSensorService);

    assert.ok(adapter);
    assert.ok(contactService);
    assert.equal(
        contactService.getCharacteristic(Characteristic.ContactSensorState).getter(),
        Characteristic.ContactSensorState.CONTACT_DETECTED,
    );

    adapter.updateDevice(
        {
            ...device,
            functionalChannels: {
                1: {...device.functionalChannels[1], windowState: "OPEN"},
            },
        },
        {},
    );

    assert.deepEqual(contactService.updates, [
        [Characteristic.ContactSensorState, Characteristic.ContactSensorState.CONTACT_NOT_DETECTED],
    ]);
});

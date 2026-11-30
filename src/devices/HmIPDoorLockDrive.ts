import type {CharacteristicValue, Service} from "homebridge";
import type {HmIPDevice, HmIPGroup} from "homematicip-cloud-client-ts";
import {connectedGet, connectedSet} from "../HmIPAvailability.js";
import type {HmIPPlatform} from "../HmIPPlatform.js";
import type {HmIPPlatformAccessory} from "../HmIPTypes.js";
import {HmIPGenericDevice} from "./HmIPGenericDevice.js";

const OPEN_LATCH_SWITCH_RESET_MILLIS = 1000;

enum LockState {
    OPEN = "OPEN",
    UNLOCKED = "UNLOCKED",
    LOCKED = "LOCKED",
}

enum MotorState {
    STOPPED = "STOPPED",
    CLOSING = "CLOSING",
    OPENING = "OPENING",
}

interface DoorLockChannel {
    functionalChannelType: string;
    acousticChannelstateDisabled: boolean;
    autoRelockDelay: number;
    autoRelockEnabled: boolean;
    doorHandleType: string;
    doorLockDirection: string;
    doorLockEndStopOffsetLocked: string;
    doorLockEndStopOffsetOpen: string;
    doorLockNeutralPosition: string;
    doorLockTurns: number;
    holdTime: string;
    lockState: LockState;
    motorState: MotorState;
}

/**
 * HomematicIP door lock drive
 *
 * HmIP-DLD
 *
 */
export class HmIPDoorLockDrive extends HmIPGenericDevice {
    private service: Service;

    private lockState: LockState = LockState.UNLOCKED;
    private motorState: MotorState = MotorState.STOPPED;
    private targetLockState = this.platform.Characteristic.LockTargetState.UNSECURED;
    private openLatch = false;
    private pin;

    constructor(platform: HmIPPlatform, accessory: HmIPPlatformAccessory) {
        super(platform, accessory);

        this.openLatch = this.accessoryConfig?.openLatch === true;
        this.pin = this.accessoryConfig?.pin;

        this.platform.log.debug(`Created door lock drive ${accessory.context.device.label}`);
        this.service = this.getOrAddService(this.platform.Service.LockMechanism, accessory.context.device.label);

        this.service
            .getCharacteristic(this.platform.Characteristic.LockCurrentState)
            .onGet(connectedGet(this.platform, this.handleLockCurrentStateGet.bind(this)));

        this.service
            .getCharacteristic(this.platform.Characteristic.LockTargetState)
            .onGet(connectedGet(this.platform, this.handleLockTargetStateGet.bind(this)))
            .onSet(connectedSet(this.platform, this.handleLockTargetStateSet.bind(this)));

        if (this.accessoryConfig?.openLatchSwitch === true) {
            const openLatchService = this.getOrAddService(
                this.platform.Service.Switch,
                `${accessory.context.device.label} Open`,
                "openLatch",
            );
            openLatchService
                .getCharacteristic(this.platform.Characteristic.On)
                .onGet(connectedGet(this.platform, () => false))
                .onSet(connectedSet(this.platform, (value) => this.handleOpenLatchSet(openLatchService, value)));
        } else {
            const openLatchService = this.accessory.getServiceById(this.platform.Service.Switch, "openLatch");
            if (openLatchService !== undefined) {
                this.platform.log.info("Removing open latch switch from %s", accessory.context.device.label);
                this.accessory.removeService(openLatchService);
            }
        }
    }

    handleLockCurrentStateGet() {
        return this.getHmKitLockCurrentState(this.lockState);
    }

    handleLockTargetStateGet() {
        return this.targetLockState;
    }

    async handleLockTargetStateSet(value: CharacteristicValue) {
        this.targetLockState = Number(value);
        this.platform.log.info(
            "Setting door lock drive %s to %s",
            this.accessory.displayName,
            this.getLockTargetStateString(value),
        );
        await this.sendLockState(this.getHmIPTargetLockState(value));
    }

    // The switch is momentary: it turns itself off again whether or not the command succeeds.
    private async handleOpenLatchSet(service: Service, value: CharacteristicValue): Promise<void> {
        if (!value) {
            return;
        }
        setTimeout(
            () => service.updateCharacteristic(this.platform.Characteristic.On, false),
            OPEN_LATCH_SWITCH_RESET_MILLIS,
        );
        this.platform.log.info("Opening latch of door lock drive %s", this.accessory.displayName);
        await this.sendLockState(LockState.OPEN);
    }

    private async sendLockState(targetLockState: LockState): Promise<void> {
        const body = {
            channelIndex: 1,
            deviceId: this.accessory.context.device.id,
            authorizationPin: this.pin !== undefined ? this.pin : "",
            targetLockState,
        };
        await this.platform.connector.command("setLockState", body);
    }

    public override updateDevice(hmIPDevice: HmIPDevice, groups: {[key: string]: HmIPGroup}) {
        super.updateDevice(hmIPDevice, groups);
        for (const channel of Object.values(hmIPDevice.functionalChannels)) {
            if (channel.functionalChannelType === "DOOR_LOCK_CHANNEL") {
                const doorLockChannel = <DoorLockChannel>channel;
                this.platform.log.debug(`Door lock drive update: ${JSON.stringify(channel)}`);

                if (doorLockChannel.lockState !== null && doorLockChannel.lockState !== this.lockState) {
                    this.lockState = doorLockChannel.lockState;
                    this.platform.log.info(
                        "Door lock drive lock state of %s changed to %s",
                        this.accessory.displayName,
                        this.lockState,
                    );
                    this.updateHmKitLockTargetState();
                    this.service.updateCharacteristic(
                        this.platform.Characteristic.LockCurrentState,
                        this.getHmKitLockCurrentState(this.lockState),
                    );
                    this.service.updateCharacteristic(
                        this.platform.Characteristic.LockTargetState,
                        this.targetLockState,
                    );
                }

                if (doorLockChannel.motorState !== null && doorLockChannel.motorState !== this.motorState) {
                    this.motorState = doorLockChannel.motorState;
                    this.platform.log.debug(
                        "Door lock drive motor state of %s changed to %s",
                        this.accessory.displayName,
                        this.motorState,
                    );
                    this.updateHmKitLockTargetState();
                    this.service.updateCharacteristic(
                        this.platform.Characteristic.LockTargetState,
                        this.targetLockState,
                    );
                }
            }
        }
    }

    private getLockTargetStateString(lockTargetState: CharacteristicValue): string {
        switch (lockTargetState) {
            case this.platform.Characteristic.LockTargetState.UNSECURED:
                return "UNSECURED";
            case this.platform.Characteristic.LockTargetState.SECURED:
                return "SECURED";
            default:
                return "UNKNOWN";
        }
    }

    private getHmIPTargetLockState(lockTargetState: CharacteristicValue): LockState {
        switch (lockTargetState) {
            case this.platform.Characteristic.LockTargetState.UNSECURED:
                if (this.openLatch) {
                    return LockState.OPEN;
                } else {
                    return LockState.UNLOCKED;
                }
            case this.platform.Characteristic.LockTargetState.SECURED:
                return LockState.LOCKED;
            default:
                return LockState.LOCKED;
        }
    }

    private getHmKitLockCurrentState(lockState: LockState): number {
        switch (lockState) {
            case LockState.LOCKED:
                return this.platform.Characteristic.LockCurrentState.SECURED;
            case LockState.UNLOCKED:
                return this.platform.Characteristic.LockCurrentState.UNSECURED;
            case LockState.OPEN:
                return this.platform.Characteristic.LockCurrentState.UNSECURED;
            default:
                return this.platform.Characteristic.LockCurrentState.UNKNOWN;
        }
    }

    private updateHmKitLockTargetState() {
        switch (this.lockState) {
            case LockState.LOCKED:
                if (this.motorState === MotorState.STOPPED) {
                    this.targetLockState = this.platform.Characteristic.LockTargetState.SECURED;
                } else {
                    this.targetLockState = this.platform.Characteristic.LockTargetState.UNSECURED;
                }
                break;
            case LockState.UNLOCKED:
                if (this.motorState === MotorState.CLOSING) {
                    this.targetLockState = this.platform.Characteristic.LockTargetState.SECURED;
                } else {
                    this.targetLockState = this.platform.Characteristic.LockTargetState.UNSECURED;
                }
                break;
            case LockState.OPEN:
                this.targetLockState = this.platform.Characteristic.LockTargetState.UNSECURED;
                break;
        }
    }
}

/**
 * Net Definitions and Physical Constants
 * Active-Interlock Cold-Chain Sensor Pod
 */

export const NETS = {
  GND: "net.GND",
  V3_3: "net.V3_3",
  VBAT: "net.VBAT",
  I2C_SDA: "net.I2C_SDA",
  I2C_SCL: "net.I2C_SCL",
  SPI_SCK: "net.SPI_SCK",
  SPI_MOSI: "net.SPI_MOSI",
  SPI_MISO: "net.SPI_MISO",
  FLASH_CS: "net.FLASH_CS",
  ACCEL_INT1: "net.ACCEL_INT1",
  TAMPER_NMI: "net.TAMPER_NMI",
  LATCH_DET: "net.LATCH_DET",
  VCAP_BUFFER: "net.VCAP_BUFFER",
  SW_NODE: "net.SW_NODE",
} as const;

export interface BoardZoneBoundary {
  zoneA_XMin: number;
  zoneA_XMax: number;
  gasketRib_X: number;
  zoneB_XMin: number;
  zoneB_XMax: number;
}

export const PHYSICAL_BOUNDS: BoardZoneBoundary = {
  zoneA_XMin: -42.5,
  zoneA_XMax: 15.0,
  gasketRib_X: 16.5,
  zoneB_XMin: 18.0,
  zoneB_XMax: 42.5,
};

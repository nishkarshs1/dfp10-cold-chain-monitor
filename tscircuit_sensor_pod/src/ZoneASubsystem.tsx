import React from "react";
import { NETS } from "./types";

/**
 * ZoneASubsystem (Hermetically Sealed Electronics Core: X from -42.5mm to +15.0mm)
 * - U2: Espressif ESP32-S3-WROOM-1-N8 MCU (Antenna faces top edge)
 * - U7: Winbond W25Q32JVSSIQ 32Mb High-Speed SPI Flash (SOIC-8)
 * - U6: Analog Devices ADXL345BCCZ 3-Axis Ultra-Low Power Accelerometer (LGA-14)
 * - U5: Melexis MLX90614ESF-DCC 35-degree IR Pyrometer (TO-39-4)
 * - J2: 4-Pin Gold-Plated SMD Wiping Pogo Cradle / Tamper Interface
 * - Decoupling: Dedicated 100nF 0402 ceramic capacitors per IC
 * - I2C Bus Pull-ups: 4.7k-ohm resistors for SDA (GPIO8) and SCL (GPIO9)
 */
export const ZoneASubsystem: React.FC = () => {
  return (
    <>
      {/* =========================================================================
          U2: ESP32-S3-WROOM-1-N8 Host MCU
          Antenna region is located at the top (pcbY > 15mm)
          ========================================================================= */}
      <chip
        name="U2"
        footprint="qfn40"
        pcbX="-2mm"
        pcbY="4mm"
        pinLabels={{
          pin1: "GND_1",
          pin2: "3V3",
          pin3: "EN",
          pin4: "GPIO4",     // ACCEL_INT1
          pin5: "GPIO5",     // TAMPER_NMI
          pin8: "GPIO8",     // I2C_SDA
          pin9: "GPIO9",     // I2C_SCL
          pin10: "GPIO10",   // FLASH_CS
          pin11: "GPIO11",   // SPI_MOSI
          pin12: "GPIO12",   // SPI_SCK
          pin13: "GPIO13",   // SPI_MISO
          pin40: "GND_2",
          pin41: "EP_GND",
        }}
      />
      <trace from=".U2 > .GND_1" to={NETS.GND} />
      <trace from=".U2 > .GND_2" to={NETS.GND} />
      <trace from=".U2 > .EP_GND" to={NETS.GND} />
      <trace from=".U2 > .3V3" to={NETS.V3_3} />
      <trace from=".U2 > .GPIO4" to={NETS.ACCEL_INT1} />
      <trace from=".U2 > .GPIO5" to={NETS.TAMPER_NMI} />
      <trace from=".U2 > .GPIO8" to={NETS.I2C_SDA} />
      <trace from=".U2 > .GPIO9" to={NETS.I2C_SCL} />
      <trace from=".U2 > .GPIO10" to={NETS.FLASH_CS} />
      <trace from=".U2 > .GPIO11" to={NETS.SPI_MOSI} />
      <trace from=".U2 > .GPIO12" to={NETS.SPI_SCK} />
      <trace from=".U2 > .GPIO13" to={NETS.SPI_MISO} />

      {/* ESP32-S3 VCC Decoupling (100nF 0402) */}
      <capacitor
        name="C_U2"
        capacitance="100nF"
        footprint="0402"
        pcbX="-8mm"
        pcbY="0mm"
      />
      <trace from=".C_U2 > .pos" to={NETS.V3_3} />
      <trace from=".C_U2 > .neg" to={NETS.GND} />

      {/* ESP32 EN Pull-Up and RC Delay (10k + 1uF) */}
      <resistor
        name="R_EN"
        resistance="10k"
        footprint="0402"
        pcbX="-8mm"
        pcbY="3mm"
      />
      <trace from=".R_EN > .left" to={NETS.V3_3} />
      <trace from=".R_EN > .right" to=".U2 > .EN" />

      <capacitor
        name="C_EN"
        capacitance="1uF"
        footprint="0402"
        pcbX="-8mm"
        pcbY="5mm"
      />
      <trace from=".C_EN > .pos" to=".U2 > .EN" />
      <trace from=".C_EN > .neg" to={NETS.GND} />

      {/* =========================================================================
          U7: Winbond W25Q32JV 32Mb SPI Flash (SOIC-8)
          Black-box audit and tamper event logging
          ========================================================================= */}
      <chip
        name="U7"
        footprint="soic8"
        pcbX="-13mm"
        pcbY="10mm"
        pinLabels={{
          pin1: "CS_N",
          pin2: "DO_MISO",
          pin3: "WP_N",
          pin4: "GND",
          pin5: "DI_MOSI",
          pin6: "CLK",
          pin7: "HOLD_N",
          pin8: "VCC",
        }}
      />
      <trace from=".U7 > .CS_N" to={NETS.FLASH_CS} />
      <trace from=".U7 > .DO_MISO" to={NETS.SPI_MISO} />
      <trace from=".U7 > .WP_N" to={NETS.V3_3} />
      <trace from=".U7 > .GND" to={NETS.GND} />
      <trace from=".U7 > .DI_MOSI" to={NETS.SPI_MOSI} />
      <trace from=".U7 > .CLK" to={NETS.SPI_SCK} />
      <trace from=".U7 > .HOLD_N" to={NETS.V3_3} />
      <trace from=".U7 > .VCC" to={NETS.V3_3} />

      {/* Flash Decoupling Capacitor (100nF 0402) */}
      <capacitor
        name="C_U7"
        capacitance="100nF"
        footprint="0402"
        pcbX="-13mm"
        pcbY="15mm"
      />
      <trace from=".C_U7 > .pos" to={NETS.V3_3} />
      <trace from=".C_U7 > .neg" to={NETS.GND} />

      {/* =========================================================================
          U6: Analog Devices ADXL345BCCZ 3-Axis Accelerometer (LGA-14)
          Motion wakeup and impact / tilt logging
          ========================================================================= */}
      <chip
        name="U6"
        footprint="lga14"
        pcbX="-10mm"
        pcbY="-14mm"
        pinLabels={{
          pin1: "VDD_IO",
          pin2: "GND_1",
          pin3: "RES_1",
          pin4: "GND_2",
          pin5: "GND_3",
          pin6: "VS",
          pin7: "CS",
          pin8: "INT1",
          pin9: "INT2",
          pin10: "NC",
          pin11: "RES_2",
          pin12: "SDO",
          pin13: "SDA",
          pin14: "SCL",
        }}
      />
      <trace from=".U6 > .VDD_IO" to={NETS.V3_3} />
      <trace from=".U6 > .GND_1" to={NETS.GND} />
      <trace from=".U6 > .RES_1" to={NETS.GND} />
      <trace from=".U6 > .GND_2" to={NETS.GND} />
      <trace from=".U6 > .GND_3" to={NETS.GND} />
      <trace from=".U6 > .VS" to={NETS.V3_3} />
      <trace from=".U6 > .CS" to={NETS.V3_3} />       {/* Tied HIGH for I2C mode */}
      <trace from=".U6 > .INT1" to={NETS.ACCEL_INT1} />
      <trace from=".U6 > .RES_2" to={NETS.GND} />
      <trace from=".U6 > .SDO" to={NETS.GND} />        {/* 0x53 I2C address */}
      <trace from=".U6 > .SDA" to={NETS.I2C_SDA} />
      <trace from=".U6 > .SCL" to={NETS.I2C_SCL} />

      {/* Accelerometer Decoupling (100nF 0402) */}
      <capacitor
        name="C_U6"
        capacitance="100nF"
        footprint="0402"
        pcbX="-10mm"
        pcbY="-19mm"
      />
      <trace from=".C_U6 > .pos" to={NETS.V3_3} />
      <trace from=".C_U6 > .neg" to={NETS.GND} />

      {/* =========================================================================
          U5: Melexis MLX90614ESF-DCC Non-Contact IR Pyrometer (TO-39-4)
          Narrow 35-degree field-of-view for surface meat/pharma cargo monitoring
          ========================================================================= */}
      <chip
        name="U5"
        footprint="to39"
        pcbX="7mm"
        pcbY="-13mm"
        pinLabels={{
          pin1: "SCL",
          pin2: "SDA",
          pin3: "VDD",
          pin4: "VSS",
        }}
      />
      <trace from=".U5 > .SCL" to={NETS.I2C_SCL} />
      <trace from=".U5 > .SDA" to={NETS.I2C_SDA} />
      <trace from=".U5 > .VDD" to={NETS.V3_3} />
      <trace from=".U5 > .VSS" to={NETS.GND} />

      {/* Pyrometer Decoupling (100nF 0402) */}
      <capacitor
        name="C_U5"
        capacitance="100nF"
        footprint="0402"
        pcbX="7mm"
        pcbY="-19mm"
      />
      <trace from=".C_U5 > .pos" to={NETS.V3_3} />
      <trace from=".C_U5 > .neg" to={NETS.GND} />

      {/* =========================================================================
          J2: 4-Pin Gold-Plated SMD Wiping Pogo Cradle & Tamper Interface
          Anti-theft continuity loop & cradle telemetry
          ========================================================= */}
      <chip
        name="J2"
        footprint="pinheader4"
        pcbX="-30mm"
        pcbY="16mm"
        pinLabels={{
          pin1: "VCC_CRADLE",
          pin2: "TAMPER_NMI",
          pin3: "LATCH_DET",
          pin4: "GND",
        }}
      />
      <trace from=".J2 > .VCC_CRADLE" to={NETS.V3_3} />
      <trace from=".J2 > .TAMPER_NMI" to={NETS.TAMPER_NMI} />
      <trace from=".J2 > .LATCH_DET" to={NETS.LATCH_DET} />
      <trace from=".J2 > .GND" to={NETS.GND} />

      {/* =========================================================================
          Shared I2C Bus Pull-Up Resistors (4.7k 0603 to 3.3V)
          ========================================================================= */}
      <resistor
        name="R_SDA"
        resistance="4.7k"
        footprint="0603"
        pcbX="3mm"
        pcbY="-5mm"
      />
      <trace from=".R_SDA > .left" to={NETS.V3_3} />
      <trace from=".R_SDA > .right" to={NETS.I2C_SDA} />

      <resistor
        name="R_SCL"
        resistance="4.7k"
        footprint="0603"
        pcbX="3mm"
        pcbY="-8mm"
      />
      <trace from=".R_SCL > .left" to={NETS.V3_3} />
      <trace from=".R_SCL > .right" to={NETS.I2C_SCL} />
    </>
  );
};

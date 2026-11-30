import React from "react";

/**
 * ============================================================================
 * Active-Interlock Cold-Chain Sensor Pod (Subsystem 2)
 * Complete Self-Contained tscircuit (React/TSX) Board Design
 *
 * Can be pasted directly into https://tscircuit.com/builder or run locally!
 * ============================================================================
 */

export const ActiveInterlockSensorPod = () => {
  return (
    <board
      width="85mm"
      height="50mm"
      center={[0, 0]}
      cornerFillet="3mm"
    >
      {/* =====================================================================
          1. Explicit System Net Declarations
          ===================================================================== */}
      <net name="GND" />
      <net name="V3_3" />
      <net name="VBAT" />
      <net name="I2C_SDA" />
      <net name="I2C_SCL" />
      <net name="SPI_SCK" />
      <net name="SPI_MOSI" />
      <net name="SPI_MISO" />
      <net name="FLASH_CS" />
      <net name="ACCEL_INT1" />
      <net name="TAMPER_NMI" />
      <net name="LATCH_DET" />
      <net name="VCAP_BUFFER" />
      <net name="SW_NODE" />

      {/* =====================================================================
          2. Mechanical Mounting Holes (4x M2.5, inset 4mm from board corners)
             Board bounds: X: [-42.5, +42.5], Y: [-25.0, +25.0]
             Hole centers: (+/- 38.5mm, +/- 21.0mm)
          ===================================================================== */}
      <hole pcbX="-38.5mm" pcbY="21mm" diameter="2.5mm" />
      <hole pcbX="38.5mm" pcbY="21mm" diameter="2.5mm" />
      <hole pcbX="-38.5mm" pcbY="-21mm" diameter="2.5mm" />
      <hole pcbX="38.5mm" pcbY="-21mm" diameter="2.5mm" />

      {/* 5.0mm diameter keepout indicators around mounting holes */}
      <silkscreencircle pcbX="-38.5mm" pcbY="21mm" radius="2.5mm" />
      <silkscreencircle pcbX="38.5mm" pcbY="21mm" radius="2.5mm" />
      <silkscreencircle pcbX="-38.5mm" pcbY="-21mm" radius="2.5mm" />
      <silkscreencircle pcbX="38.5mm" pcbY="-21mm" radius="2.5mm" />

      {/* =====================================================================
          3. IP67 Silicone Gasket Compression Rib & Dual-Zone Separation
             Gasket rib presses vertically along X = +16.5mm (from Y = -23mm to +23mm)
             Zero top-layer copper traces or vias permitted under this rib.
          ===================================================================== */}
      <silkscreenline
        x1="16.5mm"
        y1="-23mm"
        x2="16.5mm"
        y2="23mm"
        strokeWidth="2.5mm"
      />
      <silkscreentext pcbX="16.5mm" pcbY="0mm" fontSize="0.7mm">
        IP67 GASKET SEAL RIB (2.5mm KEEPOUT)
      </silkscreentext>

      <silkscreentext pcbX="-15mm" pcbY="-22mm" fontSize="0.9mm">
        ZONE A: HERMETIC CORE (MCU / PMIC / SENSORS)
      </silkscreentext>
      <silkscreentext pcbX="30mm" pcbY="-22mm" fontSize="0.8mm">
        ZONE B: GAS SNIFFER
      </silkscreentext>

      {/* =====================================================================
          4. RF Antenna Keepout Zone (ESP32-S3 PCB Meander Antenna)
          ===================================================================== */}
      <silkscreenrect
        pcbX="-2mm"
        pcbY="20mm"
        width="18mm"
        height="8mm"
      />
      <silkscreentext pcbX="-2mm" pcbY="20mm" fontSize="0.7mm">
        RF ANTENNA KEEP-OUT ZONE
      </silkscreentext>

      <silkscreentext pcbX="-12mm" pcbY="22mm" fontSize="0.9mm">
        ACTIVE-INTERLOCK SENSOR POD v2.0
      </silkscreentext>

      {/* =====================================================================
          5. POWER SUBSYSTEM (Zone A)
          ===================================================================== */}
      {/* J1: Battery Input Header (2-Pin Polarized JST-PH 2.0mm) */}
      <chip
        name="J1"
        footprint="jst_ph2"
        pcbX="-34mm"
        pcbY="-14mm"
        pinLabels={{
          pin1: "POS",
          pin2: "NEG",
        }}
      />
      <trace from=".J1 > .POS" to="net.VBAT" />
      <trace from=".J1 > .NEG" to="net.GND" />

      {/* U1: TI TPS62840DLYR 60nA Iq Buck PMIC (SON-6) */}
      <chip
        name="U1"
        footprint="son6"
        pcbX="-20mm"
        pcbY="-6mm"
        pinLabels={{
          pin1: "VIN",
          pin2: "GND",
          pin3: "EN",
          pin4: "VOS",
          pin5: "MODE",
          pin6: "SW",
        }}
      />
      <trace from=".U1 > .VIN" to="net.VBAT" />
      <trace from=".U1 > .GND" to="net.GND" />
      <trace from=".U1 > .EN" to="net.VBAT" />
      <trace from=".U1 > .VOS" to="net.V3_3" />
      <trace from=".U1 > .MODE" to="net.GND" />
      <trace from=".U1 > .SW" to="net.SW_NODE" />

      {/* L1: 2.2uH Buck Power Inductor */}
      <inductor
        name="L1"
        inductance="2.2uH"
        footprint="0805"
        pcbX="-14mm"
        pcbY="-6mm"
      />
      <trace from=".L1 > .left" to="net.SW_NODE" />
      <trace from=".L1 > .right" to="net.V3_3" />

      {/* Input / Output MLCC Decoupling (10uF 0603) */}
      <capacitor
        name="C_U1_IN"
        capacitance="10uF"
        footprint="0603"
        pcbX="-24mm"
        pcbY="-10mm"
      />
      <trace from=".C_U1_IN > .pos" to="net.VBAT" />
      <trace from=".C_U1_IN > .neg" to="net.GND" />

      <capacitor
        name="C_U1_OUT"
        capacitance="10uF"
        footprint="0603"
        pcbX="-14mm"
        pcbY="-10mm"
      />
      <trace from=".C_U1_OUT > .pos" to="net.V3_3" />
      <trace from=".C_U1_OUT > .neg" to="net.GND" />

      {/* Supercapacitor Inrush Limiter (100 ohm) & 0.5F EDLC Buffer */}
      <resistor
        name="R_LIMIT"
        resistance="100"
        footprint="0805"
        pcbX="-28mm"
        pcbY="0mm"
      />
      <trace from=".R_LIMIT > .left" to="net.VBAT" />
      <trace from=".R_LIMIT > .right" to="net.VCAP_BUFFER" />

      <capacitor
        name="C_SUPER"
        capacitance="0.5F"
        footprint="cap_radial_d8"
        pcbX="-25mm"
        pcbY="7mm"
      />
      <trace from=".C_SUPER > .pos" to="net.VCAP_BUFFER" />
      <trace from=".C_SUPER > .neg" to="net.GND" />

      <chip
        name="D_CLAMP"
        footprint="sod323"
        pcbX="-21mm"
        pcbY="0mm"
        pinLabels={{
          pin1: "ANODE",
          pin2: "CATHODE",
        }}
      />
      <trace from=".D_CLAMP > .ANODE" to="net.VCAP_BUFFER" />
      <trace from=".D_CLAMP > .CATHODE" to="net.VBAT" />

      {/* =====================================================================
          6. ZONE A SUBSYSTEM (MCU, Memory, Sensors, Tamper Interface)
          ===================================================================== */}
      {/* U2: ESP32-S3-WROOM-1-N8 Host MCU */}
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
      <trace from=".U2 > .GND_1" to="net.GND" />
      <trace from=".U2 > .GND_2" to="net.GND" />
      <trace from=".U2 > .EP_GND" to="net.GND" />
      <trace from=".U2 > .3V3" to="net.V3_3" />
      <trace from=".U2 > .GPIO4" to="net.ACCEL_INT1" />
      <trace from=".U2 > .GPIO5" to="net.TAMPER_NMI" />
      <trace from=".U2 > .GPIO8" to="net.I2C_SDA" />
      <trace from=".U2 > .GPIO9" to="net.I2C_SCL" />
      <trace from=".U2 > .GPIO10" to="net.FLASH_CS" />
      <trace from=".U2 > .GPIO11" to="net.SPI_MOSI" />
      <trace from=".U2 > .GPIO12" to="net.SPI_SCK" />
      <trace from=".U2 > .GPIO13" to="net.SPI_MISO" />

      <capacitor
        name="C_U2"
        capacitance="100nF"
        footprint="0402"
        pcbX="-8mm"
        pcbY="0mm"
      />
      <trace from=".C_U2 > .pos" to="net.V3_3" />
      <trace from=".C_U2 > .neg" to="net.GND" />

      {/* U7: Winbond W25Q32JV 32Mb SPI Flash (SOIC-8) */}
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
      <trace from=".U7 > .CS_N" to="net.FLASH_CS" />
      <trace from=".U7 > .DO_MISO" to="net.SPI_MISO" />
      <trace from=".U7 > .WP_N" to="net.V3_3" />
      <trace from=".U7 > .GND" to="net.GND" />
      <trace from=".U7 > .DI_MOSI" to="net.SPI_MOSI" />
      <trace from=".U7 > .CLK" to="net.SPI_SCK" />
      <trace from=".U7 > .HOLD_N" to="net.V3_3" />
      <trace from=".U7 > .VCC" to="net.V3_3" />

      <capacitor
        name="C_U7"
        capacitance="100nF"
        footprint="0402"
        pcbX="-13mm"
        pcbY="15mm"
      />
      <trace from=".C_U7 > .pos" to="net.V3_3" />
      <trace from=".C_U7 > .neg" to="net.GND" />

      {/* U6: Analog Devices ADXL345 3-Axis Accelerometer (LGA-14) */}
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
      <trace from=".U6 > .VDD_IO" to="net.V3_3" />
      <trace from=".U6 > .GND_1" to="net.GND" />
      <trace from=".U6 > .RES_1" to="net.GND" />
      <trace from=".U6 > .GND_2" to="net.GND" />
      <trace from=".U6 > .GND_3" to="net.GND" />
      <trace from=".U6 > .VS" to="net.V3_3" />
      <trace from=".U6 > .CS" to="net.V3_3" />
      <trace from=".U6 > .INT1" to="net.ACCEL_INT1" />
      <trace from=".U6 > .RES_2" to="net.GND" />
      <trace from=".U6 > .SDO" to="net.GND" />
      <trace from=".U6 > .SDA" to="net.I2C_SDA" />
      <trace from=".U6 > .SCL" to="net.I2C_SCL" />

      <capacitor
        name="C_U6"
        capacitance="100nF"
        footprint="0402"
        pcbX="-10mm"
        pcbY="-19mm"
      />
      <trace from=".C_U6 > .pos" to="net.V3_3" />
      <trace from=".C_U6 > .neg" to="net.GND" />

      {/* U5: Melexis MLX90614 Non-Contact IR Pyrometer (TO-39-4) */}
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
      <trace from=".U5 > .SCL" to="net.I2C_SCL" />
      <trace from=".U5 > .SDA" to="net.I2C_SDA" />
      <trace from=".U5 > .VDD" to="net.V3_3" />
      <trace from=".U5 > .VSS" to="net.GND" />

      <capacitor
        name="C_U5"
        capacitance="100nF"
        footprint="0402"
        pcbX="7mm"
        pcbY="-19mm"
      />
      <trace from=".C_U5 > .pos" to="net.V3_3" />
      <trace from=".C_U5 > .neg" to="net.GND" />

      {/* J2: 4-Pin Gold-Plated Pogo Cradle / Tamper Interface */}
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
      <trace from=".J2 > .VCC_CRADLE" to="net.V3_3" />
      <trace from=".J2 > .TAMPER_NMI" to="net.TAMPER_NMI" />
      <trace from=".J2 > .LATCH_DET" to="net.LATCH_DET" />
      <trace from=".J2 > .GND" to="net.GND" />

      {/* Shared 4.7k I2C Bus Pullups */}
      <resistor
        name="R_SDA"
        resistance="4.7k"
        footprint="0603"
        pcbX="3mm"
        pcbY="-5mm"
      />
      <trace from=".R_SDA > .left" to="net.V3_3" />
      <trace from=".R_SDA > .right" to="net.I2C_SDA" />

      <resistor
        name="R_SCL"
        resistance="4.7k"
        footprint="0603"
        pcbX="3mm"
        pcbY="-8mm"
      />
      <trace from=".R_SCL > .left" to="net.V3_3" />
      <trace from=".R_SCL > .right" to="net.I2C_SCL" />

      {/* =====================================================================
          7. ZONE B SUBSYSTEM (Gas Sniffer & 1.5mm Thermal Isolation Cutout)
          ===================================================================== */}
      {/* 1.5mm Milled Cutout Slots forming thermal barrier with 2.0mm neck */}
      <cutout
        shape="rect"
        width="9mm"
        height="1.5mm"
        pcbX="24.5mm"
        pcbY="0mm"
      />
      <cutout
        shape="rect"
        width="9mm"
        height="1.5mm"
        pcbX="35.5mm"
        pcbY="0mm"
      />

      <silkscreentext pcbX="25mm" pcbY="2mm" fontSize="0.7mm">
        1.5mm THERMAL SLOT
      </silkscreentext>
      <silkscreentext pcbX="30mm" pcbY="-2mm" fontSize="0.6mm">
        2.0mm BRIDGE
      </silkscreentext>

      {/* U3: Sensirion SGP40-DIS Gas Sensor (DFN-6) on isolated hotplate island */}
      <chip
        name="U3"
        footprint="dfn6"
        pcbX="33mm"
        pcbY="10mm"
        pinLabels={{
          pin1: "VDD",
          pin2: "VSS_1",
          pin3: "SDA",
          pin4: "VDDH",
          pin5: "VSS_2",
          pin6: "SCL",
        }}
      />
      <trace from=".U3 > .VDD" to="net.V3_3" />
      <trace from=".U3 > .VSS_1" to="net.GND" />
      <trace from=".U3 > .SDA" to="net.I2C_SDA" />
      <trace from=".U3 > .VDDH" to="net.V3_3" />
      <trace from=".U3 > .VSS_2" to="net.GND" />
      <trace from=".U3 > .SCL" to="net.I2C_SCL" />

      <capacitor
        name="C_U3"
        capacitance="100nF"
        footprint="0402"
        pcbX="33mm"
        pcbY="15mm"
      />
      <trace from=".C_U3 > .pos" to="net.V3_3" />
      <trace from=".C_U3 > .neg" to="net.GND" />

      {/* U4: Sensirion SHT31-DIS-B Ambient Temp/RH Sensor (DFN-8) */}
      <chip
        name="U4"
        footprint="dfn8"
        pcbX="33mm"
        pcbY="-10mm"
        pinLabels={{
          pin1: "SDA",
          pin2: "ADDR",
          pin3: "ALERT",
          pin4: "SCL",
          pin5: "VDD",
          pin6: "nRESET",
          pin7: "R",
          pin8: "VSS",
          pin9: "EP_GND",
        }}
      />
      <trace from=".U4 > .SDA" to="net.I2C_SDA" />
      <trace from=".U4 > .ADDR" to="net.GND" />
      <trace from=".U4 > .SCL" to="net.I2C_SCL" />
      <trace from=".U4 > .VDD" to="net.V3_3" />
      <trace from=".U4 > .nRESET" to="net.V3_3" />
      <trace from=".U4 > .R" to="net.GND" />
      <trace from=".U4 > .VSS" to="net.GND" />
      <trace from=".U4 > .EP_GND" to="net.GND" />

      <capacitor
        name="C_U4"
        capacitance="100nF"
        footprint="0402"
        pcbX="33mm"
        pcbY="-15mm"
      />
      <trace from=".C_U4 > .pos" to="net.V3_3" />
      <trace from=".C_U4 > .neg" to="net.GND" />
    </board>
  );
};

export default ActiveInterlockSensorPod;

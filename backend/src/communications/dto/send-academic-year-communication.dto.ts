import { PickType } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Matches, Min } from 'class-validator';
import { SendCustomCommunicationDto } from './send-custom-communication.dto';

export class AcademicYearCommunicationProgressDto extends PickType(
  SendCustomCommunicationDto,
  ['subject', 'message'] as const,
) {
  @Matches(/^[a-f0-9]{64}$/)
  audienceVersion: string;
}

export class SendAcademicYearCommunicationDto extends AcademicYearCommunicationProgressDto {
  @IsInt()
  @Min(0)
  offset: number;

  @IsOptional()
  @IsBoolean()
  reportBlocked?: boolean;
}

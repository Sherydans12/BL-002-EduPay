import { PickType } from '@nestjs/swagger';
import { IsInt, Matches, Min } from 'class-validator';
import { SendCustomCommunicationDto } from './send-custom-communication.dto';

export class SendAcademicYearCommunicationDto extends PickType(
  SendCustomCommunicationDto,
  ['subject', 'message'] as const,
) {
  @Matches(/^[a-f0-9]{64}$/)
  audienceVersion: string;

  @IsInt()
  @Min(0)
  offset: number;
}
